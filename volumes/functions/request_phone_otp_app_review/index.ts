import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

import requestPhoneOtp from "../main/request_phone_otp/index.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type RequestBody = {
  phone?: string;
  ip_address?: string;
  user_agent?: string;
};

const DEFAULT_REVIEW_PHONE = "+201553158154";
const DEFAULT_REVIEW_CODE = "0000";
const OTP_EXPIRES_MINUTES = 10;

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

function isAppReviewOtpEnabled() {
  return (Deno.env.get("APP_REVIEW_DEMO_OTP_ENABLED") ?? "true")
    .trim()
    .toLowerCase() !== "false";
}

function getReviewPhone() {
  return normalizePhoneNumber(
    Deno.env.get("APP_REVIEW_DEMO_OTP_PHONE") ?? DEFAULT_REVIEW_PHONE,
  );
}

function getReviewCode() {
  return Deno.env.get("APP_REVIEW_DEMO_OTP_CODE") ?? DEFAULT_REVIEW_CODE;
}

function isReviewPhone(phone: string) {
  return isAppReviewOtpEnabled() && normalizePhoneNumber(phone) === getReviewPhone();
}

async function hashOtp(otp: string, salt: string) {
  const payload = new TextEncoder().encode(`${otp}:${salt}`);
  const digest = await crypto.subtle.digest("SHA-256", payload);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function createReviewOtpRecord(params: {
  phone: string;
  ipAddress?: string;
  userAgent?: string;
}) {
  const supabase = createSupabaseClient();
  const normalizedPhone = normalizePhoneNumber(params.phone);
  const salt = crypto.randomUUID();
  const otpHash = await hashOtp(getReviewCode(), salt);
  const now = new Date();

  await supabase
    .from("phone_otps")
    .update({ status: "EXPIRED" })
    .eq("phone", normalizedPhone)
    .eq("status", "PENDING");

  const { error } = await supabase.from("phone_otps").insert({
    phone: normalizedPhone,
    code_hash: otpHash,
    code_salt: salt,
    status: "PENDING",
    attempts: 0,
    max_attempts: 3,
    expires_at: new Date(now.getTime() + OTP_EXPIRES_MINUTES * 60 * 1000)
      .toISOString(),
    ip_address: params.ipAddress,
    user_agent: params.userAgent,
    created_at: now.toISOString(),
  });

  if (error) throw error;
}

const handler = async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const body = (await req.clone().json().catch(() => null)) as RequestBody | null;
  const phone = typeof body?.phone === "string" ? body.phone : "";

  if (!phone || !isReviewPhone(phone)) {
    return requestPhoneOtp(req);
  }

  const ipAddress =
    body?.ip_address ||
    req.headers.get("x-forwarded-for") ||
    req.headers.get("x-real-ip") ||
    undefined;
  const userAgent = body?.user_agent || req.headers.get("user-agent") || undefined;

  try {
    await createReviewOtpRecord({ phone, ipAddress, userAgent });

    return new Response(
      JSON.stringify({
        success: true,
        message: "OTP sent",
        expires_in_minutes: OTP_EXPIRES_MINUTES,
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  } catch (error) {
    console.error("request_phone_otp_app_review error:", error);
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
  serve(handler);
}

export default handler;
