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
  verification_token: string;
  target_user_id: string;
};

const handler = async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const { verification_token, target_user_id } = (await req.json()) as RequestBody;

    if (!verification_token || !target_user_id) {
      return new Response(JSON.stringify({ error: "Missing parameters" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    const supabase = createClient(supabaseUrl, supabaseKey);

    // 1. Verify Token (Check phone_otps table)
    const { data: otpRecord, error: otpError } = await supabase
      .from("phone_otps")
      .select("*")
      .eq("id", verification_token)
      .single();

    if (otpError || !otpRecord) {
      return new Response(JSON.stringify({ error: "Invalid verification token" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (otpRecord.status !== "VERIFIED") {
      return new Response(JSON.stringify({ error: "OTP not verified" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const verifiedAt = new Date(otpRecord.verified_at).getTime();
    if (Date.now() - verifiedAt > 10 * 60 * 1000) {
      return new Response(JSON.stringify({ error: "Verification token expired" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 2. Validate Target User & Fetch Tenant ID
    let tenantId: string | null = null;
    let userEmail: string | undefined = undefined;
    const normalizedPhone = otpRecord.phone.replace(/[^\+0-9]/g, "");
    const phoneDigits = normalizedPhone.replace(/\D/g, "");
    const phoneCandidates = normalizedPhone === phoneDigits
      ? [normalizedPhone]
      : [normalizedPhone, phoneDigits];

    const { data: publicUser } = await supabase
      .from("users")
      .select("id, phone, email")
      .eq("id", target_user_id)
      .maybeSingle();

    if (!publicUser || !phoneCandidates.includes(publicUser.phone)) {
      return new Response(JSON.stringify({ error: "Phone does not match verified OTP." }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // A. Check Staff Match
    const { data: staffMatch } = await supabase
      .from("staff")
      .select("id, tenant_id, user_id")
      .eq("user_id", target_user_id)
      .maybeSingle();

    if (staffMatch) {
      tenantId = staffMatch.tenant_id;
    }

    // B. Check Owner Match (if not staff)
    if (!staffMatch) {
      const { data: ownerUser } = await supabase.auth.admin.getUserById(target_user_id);

      if (ownerUser?.user) {
        userEmail = ownerUser.user.email ?? undefined;
        const ownerPhone = ownerUser.user.phone ?? "";
        if (!phoneCandidates.includes(ownerPhone)) {
          return new Response(JSON.stringify({ error: "Phone does not match verified OTP." }), {
            status: 401,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        // Valid User, search for their tenant
        const { data: tenantData } = await supabase
          .from("tenants")
          .select("id")
          .eq("owner_id", target_user_id)
          .single();
        if (tenantData) {
          tenantId = tenantData.id;
        }
      }
    }

    if (!tenantId) {
      // Failing safely: If no tenant found but user is valid (maybe new owner without salon yet?),
      // we might allow login but with empty tenant? 
      // For Strict Multi-Tenancy, we should probably FAIL or handle "Onboarding" mode.
      // For now, let's error to be safe.
      return new Response(JSON.stringify({ error: "No Tenant/Salon found for this user account." }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 3. Mint Custom JWT using Shared Helper
    const sessionData = await createSession(
      supabase,
      target_user_id,
      otpRecord.phone,
      userEmail, // might be undefined, helper handles it
      tenantId, // we found it above
      staffMatch ? 'staff' : 'owner'
    );

    console.log(`Minted JWT for user ${target_user_id} with tenant ${tenantId}`);

    return new Response(JSON.stringify({
      success: true,
      access_token: sessionData.access_token,
      refresh_token: sessionData.refresh_token,
      user: sessionData.user
    }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  } catch (error: any) {
    console.error("login_selected_account error:", error);
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
};

if (import.meta.main) {
  serve(handler)
}

export default handler
