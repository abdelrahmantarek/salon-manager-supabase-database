import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient, AuthApiError } from "jsr:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
);

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
    status,
  });
}

async function getExistingUserByPhone(phone: string) {
  const { data, error } = await supabase.auth.admin.listUsers({ perPage: 100 });
  if (error) throw error;

  const norm = (p: any) => String(p ?? "").replace(/[^\d]/g, ""); // يشيل + ومسافات ورموز

  const users = data?.users ?? [];
  const target = norm(phone);

  const match = users.find((u: any) => norm(u.phone) === target);

  return match ?? null;
}

function roleIsOwner(user: any) {
  return user?.raw_user_meta_data?.role === "owner";
}

function normalizePhoneNumber(phone: string) {
  return phone.replace(/[^\+0-9]/g, "");
}

function buildPhoneCandidates(normalizedPhone: string) {
  const digits = normalizedPhone.replace(/\D/g, "");
  return normalizedPhone === digits ? [normalizedPhone] : [normalizedPhone, digits];
}

async function resolveTenantId(req: Request) {
  const authHeader = req.headers.get("Authorization") ?? req.headers.get("authorization") ?? "";
  const tokenFromHeader = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7)
    : authHeader;
  const accessToken = tokenFromHeader.trim();

  if (!accessToken) {
    return { error: "missing_access_token", status: 401 } as const;
  }

  if (!supabaseUrl || !supabaseAnonKey) {
    return { error: "missing_supabase_config", status: 500 } as const;
  }

  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });

  const {
    data: { user },
    error: userError,
  } = await authClient.auth.getUser(accessToken);

  if (userError || !user) {
    return { error: "unauthorized", status: 401 } as const;
  }

  const tenantId = user.app_metadata?.tenant_id;
  if (!tenantId) {
    return { error: "missing_tenant_id", status: 400 } as const;
  }

  return { tenantId } as const;
}

async function isPhoneUsedInTenant(phone: string, tenantId: string) {
  const normalizedPhone = normalizePhoneNumber(phone);
  const phoneCandidates = buildPhoneCandidates(normalizedPhone);

  const { data, error } = await supabase
    .from("staff_full_info")
    .select("staff_id, user_id, phone, is_active")
    .eq("tenant_id", tenantId)
    .in("phone", phoneCandidates)
    .limit(1)
    .maybeSingle();

  if (error) throw error;

  return data?.is_active === true;
}

async function isPhoneOwnedByTenantOwner(phone: string, tenantId: string) {
  const normalizedPhone = normalizePhoneNumber(phone);
  const phoneCandidates = buildPhoneCandidates(normalizedPhone);

  const { data: tenant, error: tenantError } = await supabase
    .from("tenants")
    .select("owner_id")
    .eq("id", tenantId)
    .maybeSingle();

  if (tenantError) throw tenantError;
  if (!tenant?.owner_id) return false;

  const { data: ownerData, error: ownerError } =
    await supabase.auth.admin.getUserById(tenant.owner_id);

  if (ownerError) throw ownerError;
  const ownerPhone = ownerData?.user?.phone ?? "";

  return phoneCandidates.includes(normalizePhoneNumber(ownerPhone));
}

const handler = async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const { phone, password, email } = await req.json();

    if (!phone || !password) {
      return jsonResponse({ error: "Phone and password are required" }, 400);
    }

    const tenantResult = await resolveTenantId(req);
    if ("error" in tenantResult) {
      return jsonResponse({ error: tenantResult.error }, tenantResult.status);
    }

    const isDuplicateInTenant = await isPhoneUsedInTenant(
      phone,
      tenantResult.tenantId
    );

    if (isDuplicateInTenant) {
      return jsonResponse({ error: "phone_already_in_tenant" }, 409);
    }

    const isOwnerPhone = await isPhoneOwnedByTenantOwner(
      phone,
      tenantResult.tenantId
    );

    if (isOwnerPhone) {
      return jsonResponse({ error: "phone_belongs_to_owner" }, 409);
    }

    const createPayload: Record<string, unknown> = {
      phone,
      phone_confirm: true,
      password,
      user_metadata: { source: "staff_creation" },
    };

    if (email) {
      createPayload.email = email;
      createPayload.email_confirm = true;
    }

    const { data, error } = await supabase.auth.admin.createUser(createPayload);

    // Success
    if (!error) {
      return jsonResponse({ user: data, isExisting: false }, 200);
    }

    // Handle AuthApiError (typical)
    const msg = (error.message ?? "").toLowerCase();
    const status = (error as any).status;

    const isAlreadyExists =
      status === 422 ||
      msg.includes("already registered") ||
      (msg.includes("phone") && msg.includes("registered")) ||
      (msg.includes("email") && msg.includes("registered")) ||
      msg.includes("already exists") ||
      msg.includes("duplicate");

    if (isAlreadyExists) {
      const existing = await getExistingUserByPhone(phone);

      if (!existing) {
        // Inconsistency: auth says exists but not found in list
        return jsonResponse(
          { error: "AUTH_EXISTS_BUT_NOT_FOUND", details: error.message },
          409
        );
      }

      return jsonResponse({ user: existing, isExisting: true }, 200);
    }

    // Validation-level codes (best-effort)
    if (error instanceof AuthApiError) {
      const code = (error as any).code;

      if (code === "invalid_password") return jsonResponse({ error: "invalid_password" }, 400);
      if (code === "invalid_email") return jsonResponse({ error: "invalid_email" }, 400);
      if (code === "invalid_phone") return jsonResponse({ error: "invalid_phone" }, 400);
    }

    // Unknown / system error
    return jsonResponse({ error: error.message }, 500);
  } catch (e: any) {
    console.error("Function error:", e);
    return jsonResponse({ error: e?.message ?? "Unexpected error" }, 500);
  }
};

if (import.meta.main) serve(handler);

export default handler;
