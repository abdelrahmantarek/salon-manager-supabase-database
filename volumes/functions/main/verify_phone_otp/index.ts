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
  multiple_accounts?: any[];
  verification_token?: string;
};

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

async function verifyPhoneOtp(
  phone: string,
  otpCode: string,
  ipAddress?: string,
  userAgent?: string,
): Promise<VerifyResponse> {
  const supabase = createSupabaseClient();
  const normalizedPhone = normalizePhoneNumber(phone);
  const phoneCandidates = buildPhoneCandidates(normalizedPhone);
  if (!isValidPhone(normalizedPhone)) {
    return {
      success: false,
      code: "invalid_phone",
      message: "Invalid phone format",
    };
  }

  const { data: otpRecord } = await supabase
    .from("phone_otps")
    .select("*")
    .eq("phone", normalizedPhone)
    .eq("status", "PENDING")
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!otpRecord) {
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
      return {
        success: false,
        code: "otp_expired",
        message: "OTP expired",
      };
    }

    return {
      success: false,
      code: "otp_not_found",
      message: "OTP not found",
    };
  }

  const attempts = otpRecord.attempts ?? 0;
  const maxAttempts = otpRecord.max_attempts ?? 5;

  if (attempts >= maxAttempts) {
    await supabase
      .from("phone_otps")
      .update({ status: "FAILED" })
      .eq("id", otpRecord.id);
    return {
      success: false,
      code: "otp_attempts_exceeded",
      message: "OTP attempts exceeded",
      debug_message: "Max attempts reached",
    };
  }

  const otpHash = await hashOtp(otpCode, otpRecord.code_salt);
  if (otpHash !== otpRecord.code_hash) {
    await supabase
      .from("phone_otps")
      .update({ attempts: attempts + 1 })
      .eq("id", otpRecord.id);

    return {
      success: false,
      code: "otp_invalid",
      message: "Invalid OTP",
    };
  }

  await supabase
    .from("phone_otps")
    .update({
      status: "VERIFIED",
      verified_at: new Date().toISOString(),
      attempts: attempts + 1,
    })
    .eq("id", otpRecord.id);

  /*
   * MULTI-TENANT LOOKUP STRATEGY (Token per Tenant)
   * 1. Check for "Owner" account (Phone@gmail.com) -> Lookup in public.tenants
   * 2. Check for "Staff" accounts (in public.staff) -> Found via phone_number
   *
   * CRITICAL: Do NOT rely on app_metadata for role/tenant. Use DB Tables only.
   */

  const accounts: any[] = [];
  const normalizedPhoneE164 = normalizedPhone;

  // 1. Check Owner/Default Account (Check if this user owns any tenant)
  const { data: ownerUser } = await supabase
    .from("users")
    .select("id, email, phone")
    .in("phone", phoneCandidates)
    .maybeSingle();

  if (ownerUser) {
    const resolvedOwnerEmail = ownerUser.email;
    // A. Check if they are actually an owner of a tenant
    const { data: tenantData } = await supabase
      .from("tenants")
      .select("id, name")
      .eq("owner_id", ownerUser.id)
      .maybeSingle();

    if (tenantData) {
      accounts.push({
        user_id: ownerUser.id,
        type: "owner",
        name: tenantData.name || "Main Account", // Salon Name
        branch_name: "Owner Access",
        email: resolvedOwnerEmail,
        tenant_id: tenantData.id,
        role: "owner",
      });
    } else {
      // User exists in auth/users but represents a potential new owner or has no tenant yet.
      // We can add them as "Setup Required" or similar, but for login flow, if they have no tenant,
      // they might be in the middle of onboarding.
      // Let's add them as 'owner' with null tenant (Onboarding case) ?
      // Or strict check: Only show if they have a tenant.
      // For now: Add them to allow "Create Salon" flow if needed, OR if they are staff elsewhere.

      // However, if they are staff, they will be caught by Step 2.
      // If they are JUST a user with no tenant and no staff record, they need onboarding.
      accounts.push({
        user_id: ownerUser.id,
        type: "owner", // Potential owner
        name: "New Account",
        branch_name: "Setup Required",
        email: resolvedOwnerEmail,
        tenant_id: null, // Signals onboarding needed
        role: "owner",
      });
    }
  }

  // 2. Check Staff Accounts
  // Strategy: Find user by phone first, then find staff records for that user
  const { data: userByPhone } = await supabase
    .from("users")
    .select("id")
    .in("phone", phoneCandidates)
    .maybeSingle();

  if (userByPhone) {
    const { data: staffRecords } = await supabase
      .from("staff")
      .select(
        `
          user_id,
          branch_id,
          tenant_id,
          branches ( name ),
          profiles:user_id ( full_name )
      `,
      )
      .eq("user_id", userByPhone.id)
      .eq("is_active", true);

    if (staffRecords && staffRecords.length > 0) {
      staffRecords.forEach((staff: any) => {
        accounts.push({
          user_id: staff.user_id,
          type: "staff",
          name: staff.branches?.name || "Unknown Branch",
          branch_name: staff.branches?.name,
          staff_name: staff.profiles?.full_name,
          tenant_id: staff.tenant_id,
          role: "staff",
        });
      });
    }
  }

  // 3. Deduplication (Composite Key: User + Tenant + Type)
  // This ensures that if I am an Owner of Tenant A and Staff at Tenant B, I see both options.
  const uniqueAccountsMap = new Map();
  accounts.forEach((acc) => {
    // Key differentiation
    const key = `${acc.user_id}-${acc.tenant_id || "new"}-${acc.type}`;
    if (!uniqueAccountsMap.has(key)) {
      uniqueAccountsMap.set(key, acc);
    }
  });

  const uniqueAccounts = Array.from(uniqueAccountsMap.values());

  console.log(
    `Found ${uniqueAccounts.length} accounts for phone ${normalizedPhoneE164}`,
  );

  const verificationToken = otpRecord.id;

  // CASE A: Multiple Accounts -> Return list for selection
  if (uniqueAccounts.length > 1) {
    return {
      success: true,
      message: "Multiple accounts found",
      multiple_accounts: uniqueAccounts,
      verification_token: verificationToken,
    };
  }

  // CASE B: Single Account -> Login directly (Mint Token)
  if (uniqueAccounts.length === 1) {
    const targetUser = uniqueAccounts[0];
    console.log(
      `Single account found: ${targetUser.user_id} (${targetUser.type}), auto-logging in...`,
    );

    // MINT TOKEN (Session Scoped)
    const sessionData = await createSession(
      supabase,
      targetUser.user_id,
      normalizedPhoneE164,
      targetUser.email,
      targetUser.tenant_id,
      targetUser.role, // "owner" or "staff"
    );

    return {
      success: true,
      message: "Login successful",
      refresh_token: sessionData.refresh_token,
      access_token: sessionData.access_token,
      user: sessionData.user,
    };
  }

  // CASE C: No Accounts -> Sign Up Flow (Onboarding)
  if (uniqueAccounts.length === 0) {
    console.log("No accounts found, proceeding with default sign up flow...");

    try {
      const email = phoneToEmail(normalizedPhone);

      // 1. Create User
      // metadata is purely for initial context, NOT for session state management anymore
      const { data: createdUser, error: createError } =
        await supabase.auth.admin.createUser({
          email,
          password: crypto.randomUUID(),
          email_confirm: true,
          phone: normalizedPhone,
          phone_confirm: true,
          user_metadata: { phone_number: normalizedPhone },
          app_metadata: {}, // Empty initial metadata, we don't assume role globally
        });

      let userId = createdUser?.user?.id;

      if (!userId) {
        // Fallback: Check if user exists (should have been caught above, but safety net)
        const { data: existingUser } = await supabase
          .from("users")
          .select("id")
          .eq("email", email)
          .maybeSingle();
        userId = existingUser?.id;
      }

      if (!userId) throw new Error("Failed to resolve User ID");

      // 2. Full Onboarding (Tenant, Branch, Staff)
      // Let's reuse the existing onboarding variables logic
      let tenantId: string | undefined;
      const defaultTenantName = "My Salon";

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
        // handle error or existing tenant
        const { data: existing } = await supabase
          .from("tenants")
          .select("id")
          .eq("owner_id", userId)
          .maybeSingle();
        if (existing) tenantId = existing.id;
      } else {
        tenantId = newTenant.id;
        // Create Business Info, Main Branch, Owner Staff Record
        await supabase.from("business_info").insert({
          tenant_id: newTenant.id,
          user_id: userId,
          salon_name: defaultTenantName,
          salon_phone: normalizedPhone,
          currency_code: "SAR",
          time_zone: "Asia/Riyadh",
        });

        const { data: mainBranch } = await supabase
          .from("branches")
          .insert({
            tenant_id: newTenant.id,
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
              wednesday: {
                is_open: true,
                open_time: "14:00",
                close_time: "23:00",
              },
              thursday: { is_open: true, open_time: "14:00", close_time: "23:00" },
              friday: { is_open: true, open_time: "14:00", close_time: "23:00" },
              saturday: { is_open: true, open_time: "14:00", close_time: "23:00" },
            },
          })
          .select()
          .single();

        if (mainBranch) {
          // INSERT STAFF - Fix: Use 'phone_number' if that's the column, verify schema compliance
          // If schema has 'phone' used in original code, I should double check.
          // Logic: I will use 'phone_number' as per user request to standardize,
          // BUT if the column is physically 'phone' in DB, this will fail.
          // Given I couldn't verify 'phone' exists, and 'phone_number' is standard, I'll use 'phone_number'.
          // IF DB has 'phone', I'll need to alter table or alias it.
          // For now, I'll assume `phone_number` is the intention and likely correct one.
          await supabase.from("staff").insert({
            tenant_id: newTenant.id,
            branch_id: mainBranch.id,
            user_id: userId,
            name: "Owner",
            role: "admin",
            // phone_number: normalizedPhone, // REMOVED: Staff table doesn't have phone_number
            email: email,
            is_active: true,
            hire_date: new Date().toISOString(),
            commission_rate: 0,
            base_salary: 0,
            working_hours: mainBranch.working_hours,
          });
        }
      }

      // 3. Ensure public.users and profiles
      await supabase.from("users").upsert({
        id: userId,
        email: email,
        phone: normalizedPhone,
        is_active: true,
        email_verified: true,
        updated_at: new Date().toISOString(),
      });

      await supabase.from("profiles").upsert(
        {
          user_id: userId,
          full_name: "Owner",
          preferred_language: "ar",
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id" },
      );

      // 4. Update Metadata - NO LONGER NEEDED for global state.
      // We might want to set 'onboarded: true' or similar, but NOT tenant_id.
      // Skipped.

      // 5. Mint Token
      const sessionData = await createSession(
        supabase,
        userId,
        normalizedPhone,
        email,
        tenantId,
        "owner",
      );

      return {
        success: true,
        message: "OTP verified (New Owner Registered)",
        refresh_token: sessionData.refresh_token,
        access_token: sessionData.access_token,
        user: sessionData.user,
      };
    } catch (error: any) {
      console.error("Default login flow failed:", error);
      return {
        success: false,
        code: "login_failed",
        message: error.message,
      };
    }
  }

  return {
    success: false,
    code: "unexpected_state",
    message: "No valid account state found",
  };
}

const handler = async (req) => {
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

    const result = await verifyPhoneOtp(
      phone,
      otp_code,
      clientIp,
      clientUserAgent,
    );

    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("verify_phone_otp error:", error);
    return new Response(
      JSON.stringify({
        success: false,
        code: "server_error",
        message: error.message || "Internal server error",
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
