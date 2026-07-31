import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { createSession } from "../_shared/jwt.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type RequestBody = {
  phone: string;
  otp_code: string;
  ip_address?: string;
  user_agent?: string;
};

type VerifyResponse = {
  success: boolean;
  code?: string;
  message: string;
  refresh_token?: string;
  access_token?: string;
  user?: any;
  debug_message?: string;
};

// --- Clients & Utils ---
function createSupabaseClient() {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

  if (!supabaseUrl || !supabaseKey) {
    throw new Error("Supabase configuration is missing");
  }

  return createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false },
  });
}

function normalizePhoneNumber(phone: string) {
  return phone.replace(/[^\+0-9]/g, "");
}

function buildPhoneCandidates(normalizedPhone: string) {
  const digits = normalizedPhone.replace(/\D/g, "");
  return normalizedPhone === digits ? [normalizedPhone] : [normalizedPhone, digits];
}

function isValidPhone(phone: string) {
  return /^\+[1-9]\d{1,14}$/.test(phone);
}

async function hashOtp(otp: string, salt: string) {
  const payload = new TextEncoder().encode(`${otp}:${salt}`);
  const digest = await crypto.subtle.digest("SHA-256", payload);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function phoneToEmail(phone: string) {
  const digits = phone.replace(/\D/g, "");
  return `${digits}@gmail.com`;
}

function ok(payload: VerifyResponse): VerifyResponse {
  return payload;
}

function fail(code: string, message: string): VerifyResponse {
  return { success: false, code, message };
}

// --- OTP ---
async function loadPendingOtp(
  supabase: any,
  normalizedPhone: string,
): Promise<any | null> {
  const { data } = await supabase
    .from("phone_otps")
    .select("*")
    .eq("phone", normalizedPhone)
    .eq("status", "PENDING")
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ?? null;
}

async function expireLatestOtp(supabase: any, normalizedPhone: string) {
  const { data: latestOtp } = await supabase
    .from("phone_otps")
    .select("id, expires_at, status")
    .eq("phone", normalizedPhone)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (latestOtp?.expires_at && latestOtp.status === "PENDING") {
    await supabase
      .from("phone_otps")
      .update({ status: "EXPIRED" })
      .eq("id", latestOtp.id);
    return true;
  }
  return false;
}

async function verifyOtp(
  supabase: any,
  otpRecord: any,
  otpCode: string,
): Promise<VerifyResponse | null> {
  const attempts = otpRecord.attempts ?? 0;
  const maxAttempts = otpRecord.max_attempts ?? 5;

  if (attempts >= maxAttempts) {
    await supabase
      .from("phone_otps")
      .update({ status: "FAILED" })
      .eq("id", otpRecord.id);
    return fail("otp_attempts_exceeded", "OTP attempts exceeded");
  }

  const otpHash = await hashOtp(otpCode, otpRecord.code_salt);
  if (otpHash !== otpRecord.code_hash) {
    await supabase
      .from("phone_otps")
      .update({ attempts: attempts + 1 })
      .eq("id", otpRecord.id);

    return fail("otp_invalid", "Invalid OTP");
  }

  await supabase
    .from("phone_otps")
    .update({
      status: "VERIFIED",
      verified_at: new Date().toISOString(),
      attempts: attempts + 1,
    })
    .eq("id", otpRecord.id);

  return null;
}

// --- Auth / Users ---
async function ensureAuthUser(
  supabase: any,
  normalizedPhone: string,
  phoneCandidates: string[],
): Promise<{ userId?: string; error?: VerifyResponse }> {
  const { data: createdUser, error: createError } =
    await supabase.auth.admin.createUser({
      phone: normalizedPhone,
      phone_confirm: true,
      password: crypto.randomUUID(),
      user_metadata: {
        phone_number: normalizedPhone,
        role: "owner",
      },
    });

  if (createError) {
    const { data: usersList } = await supabase.auth.admin.listUsers({
      perPage: 100,
    });
    const match = usersList?.users.find((u: any) =>
      phoneCandidates.includes(u.phone),
    );
    if (match) return { userId: match.id };
  } else {
    return { userId: createdUser?.user?.id };
  }

  return {
    error: fail(
      "user_creation_failed",
      "Could not create or find user. Please contact support.",
    ),
  };
}

async function ensurePublicUser(
  supabase: any,
  userId: string,
  email: string,
  normalizedPhone: string,
) {
  await supabase.from("users").upsert({
    id: userId,
    email: email,
    phone: normalizedPhone,
    is_active: true,
    email_verified: true,
    updated_at: new Date().toISOString(),
  });
}

async function ensureProfile(supabase: any, userId: string) {
  await supabase.from("profiles").upsert(
    {
      user_id: userId,
      full_name: "Owner",
      preferred_language: "ar",
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );
}

async function confirmPhone(supabase: any, userId: string, phone: string) {
  await supabase.auth.admin.updateUserById(userId, {
    phone: phone,
    phone_confirm: true,
    user_metadata: {
      phone_number: phone,
    },
  });
}

// --- Tenant Bootstrap ---
async function resolveTenantId(
  supabase: any,
  userId: string,
): Promise<string | undefined> {
  const { data: existingTenant } = await supabase
    .from("tenants")
    .select("id")
    .eq("owner_id", userId)
    .maybeSingle();
  return existingTenant?.id;
}

async function ensureTenant(
  supabase: any,
  userId: string,
  defaultTenantName: string,
): Promise<string | undefined> {
  const existingId = await resolveTenantId(supabase, userId);
  if (existingId) return existingId;

  const { data: newTenant, error: tenantError } = await supabase
    .from("tenants")
    .insert({
      name: defaultTenantName,
      owner_id: userId,
      status: "active",
    })
    .select()
    .single();

  if (tenantError) {
    console.error("Failed to create default tenant:", tenantError);
    return undefined;
  }
  return newTenant.id;
}

async function ensureBusinessInfo(
  supabase: any,
  tenantId: string,
  userId: string,
  normalizedPhone: string,
  defaultTenantName: string,
) {
  const { data: existingBusiness } = await supabase
    .from("business_info")
    .select("id")
    .eq("tenant_id", tenantId)
    .maybeSingle();

  if (existingBusiness) return;

  await supabase.from("business_info").insert({
    tenant_id: tenantId,
    user_id: userId,
    salon_name: defaultTenantName,
    salon_phone: normalizedPhone,
    currency_code: "SAR",
    time_zone: "Asia/Riyadh",
  });
}

async function ensureBranch(
  supabase: any,
  tenantId: string,
  userId: string,
  normalizedPhone: string,
): Promise<{ id?: string; working_hours?: any }> {
  const { data: existingBranch } = await supabase
    .from("branches")
    .select("id, working_hours")
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (existingBranch?.id) return existingBranch;

  const { data: mainBranch, error: branchError } = await supabase
    .from("branches")
    .insert({
      tenant_id: tenantId,
      owner_id: userId,
      name: defaultTenantName,
      address: "غير محدد",
      city: "الرياض",
      latitude: 24.7136,
      longitude: 46.6753,
      phone_number: normalizedPhone,
      is_active: true,
      working_hours: {
        sunday: { is_open: true, open_time: "14:00", close_time: "23:00" },
        monday: { is_open: true, open_time: "14:00", close_time: "23:00" },
        tuesday: { is_open: true, open_time: "14:00", close_time: "23:00" },
        wednesday: { is_open: true, open_time: "14:00", close_time: "23:00" },
        thursday: { is_open: true, open_time: "14:00", close_time: "23:00" },
        friday: { is_open: true, open_time: "14:00", close_time: "23:00" },
        saturday: { is_open: true, open_time: "14:00", close_time: "23:00" },
      },
    })
    .select()
    .single();

  if (branchError) {
    console.error("Failed to create default branch:", branchError);
    return {};
  }

  return mainBranch;
}

async function ensureOwnerStaff(
  supabase: any,
  tenantId: string,
  branchId: string,
  userId: string,
  normalizedPhone: string,
  email: string,
  workingHours?: any,
) {
  const { data: existingStaff } = await supabase
    .from("staff")
    .select("id, is_active")
    .eq("tenant_id", tenantId)
    .eq("user_id", userId)
    .maybeSingle();

  if (!existingStaff) {
    const { error } = await supabase.from("staff").insert({
      tenant_id: tenantId,
      branch_id: branchId,
      user_id: userId,
      specialization: "Owner",
      role: "admin",
      is_active: true,
      hire_date: new Date().toISOString(),
      commission_rate: 0,
      base_salary: 0,
      working_hours: workingHours ?? null,
    });
    if (error) {
      console.error("Failed to create owner staff:", error);
    }
    return;
  }

  if (existingStaff?.is_active === false) {
    const { error } = await supabase
      .from("staff")
      .update({ is_active: true, branch_id: branchId })
      .eq("id", existingStaff.id);
    if (error) {
      console.error("Failed to reactivate owner staff:", error);
    }
  }
}

async function markOtpVerified(
  supabase: any,
  otpRecordId: string,
  ipAddress?: string,
  userAgent?: string,
) {
  await supabase
    .from("phone_otps")
    .update({
      ip_address: ipAddress,
      user_agent: userAgent,
    })
    .eq("id", otpRecordId);
}

async function verifySignupOtp(
  phone: string,
  otpCode: string,
  ipAddress?: string,
  userAgent?: string,
): Promise<VerifyResponse> {
  const supabase = createSupabaseClient();
  const normalizedPhone = normalizePhoneNumber(phone);
  const phoneCandidates = buildPhoneCandidates(normalizedPhone);
  if (!isValidPhone(normalizedPhone)) {
    return fail("invalid_phone", "Invalid phone format");
  }

  const otpRecord = await loadPendingOtp(supabase, normalizedPhone);

  if (!otpRecord) {
    const expired = await expireLatestOtp(supabase, normalizedPhone);
    if (expired) return fail("otp_expired", "OTP expired");
    return fail("otp_not_found", "OTP not found");
  }

  const otpError = await verifyOtp(supabase, otpRecord, otpCode);
  if (otpError) return otpError;

  try {
    const email = phoneToEmail(normalizedPhone);
    console.log(`Processing SIGNUP for phone: ${normalizedPhone}`);

    // 1. Create user in Auth (Sign Up)
    const { userId, error } = await ensureAuthUser(
      supabase,
      normalizedPhone,
      phoneCandidates,
    );
    if (error) return error;
    if (!userId) {
      return fail(
        "user_creation_failed",
        "Could not create or find user. Please contact support.",
      );
    }

    // 2. FORCE UPDATE Metadata & Phone (Critical Fix)
    // We will do this AFTER creating the tenant so we can include tenant_id in metadata as well. So we defer step 2 slightly.

    // 2.a Create Tenant (Company) Immediately, verifying uniqueness first
    const defaultTenantName = "My Salon";
    const tenantId = await ensureTenant(supabase, userId, defaultTenantName);
    if (!tenantId) {
      return fail(
        "tenant_creation_failed",
        "Could not create tenant. Please contact support.",
      );
    }

    await ensureBusinessInfo(
      supabase,
      tenantId,
      userId,
      normalizedPhone,
      defaultTenantName,
    );

    const branch = await ensureBranch(
      supabase,
      tenantId,
      userId,
      normalizedPhone,
    );

    if (branch?.id) {
      await ensureOwnerStaff(
        supabase,
        tenantId,
        branch.id,
        userId,
        normalizedPhone,
        email,
        branch.working_hours,
      );
    }

    // 2.c Update User Metadata - REMOVED
    // We strictly avoid global metadata updating for role/tenant.
    // The Token Minting process below will handle session context.
    /*
    const { error: updateError } = await supabase.auth.admin.updateUserById(
      userId,
      {
        phone: normalizedPhone,
        phone_confirm: true,
        user_metadata: {
          phone_number: normalizedPhone,
          role: 'owner', // Removed
          tenant_id: tenantId // Removed
        },
        app_metadata: {
          role: 'owner', // Removed
          tenant_id: tenantId // Removed
        }
      }
    );

    if (updateError) {
      console.error("Failed to force update user metadata:", updateError);
    } else {
      console.log("User metadata updated (Limited to non-session fields).");
    }
    */

    // We still update phone_confirm just in case
    await confirmPhone(supabase, userId, normalizedPhone);

    // 3. Ensure user exists in public.users with 'owner' role
    await ensurePublicUser(supabase, userId, email, normalizedPhone);
    await ensureProfile(supabase, userId);

    // 4. Generate Session using Custom JWT Minting
    // REPLACE Standard Flow with Custom Minting
    // We already have userId and tenantId (even if it's new/undefined, though logic above creates it)

    console.log("Minting Custom Token for Signup/New Owner...");

    // Pass 'owner' role explicitly since verify_signup is for owners
    // NOW RENAMED TO createSession
    const sessionData = await createSession(
      supabase,
      userId,
      normalizedPhone,
      email,
      tenantId, // Should be defined now
      "owner",
    );

    await markOtpVerified(supabase, otpRecord.id, ipAddress, userAgent);

    return ok({
      success: true,
      message: "Signup Verified",
      refresh_token: sessionData.refresh_token,
      access_token: sessionData.access_token,
      // @ts-ignore
      user: sessionData.user,
      // @ts-ignore
      expires_in: sessionData.expires_in,
    });
  } catch (error: any) {
    console.error("verifySignupOtp exception:", error);
    return fail(
      "session_create_exception",
      error.message || "Failed to create session",
    );
  }
}

const handler = async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const { phone, otp_code, ip_address, user_agent } =
      (await req.json()) as RequestBody;

    if (!phone || !otp_code) {
      return new Response(
        JSON.stringify({
          success: false,
          code: "invalid_request",
          message: "Phone and otp_code are required",
        }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    const clientIp =
      ip_address ||
      req.headers.get("x-forwarded-for") ||
      req.headers.get("x-real-ip") ||
      undefined;
    const clientUserAgent =
      user_agent || req.headers.get("user-agent") || undefined;

    const result = await verifySignupOtp(
      phone,
      otp_code,
      clientIp,
      clientUserAgent,
    );

    return new Response(JSON.stringify(result), {
      status: 200, // FORCE 200 to ensure client receives the JSON body with error details
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("verify_phone_otp error:", error);
    return new Response(
      JSON.stringify({
        success: false,
        code: "server_error",
        message: "Internal server error",
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  }
};

if (import.meta.main) {
  serve(handler)
}

export default handler
