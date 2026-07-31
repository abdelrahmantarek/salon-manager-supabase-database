import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { TelegramSender } from "../_shared/telegram.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type RequestBody = {
  phone: string;
  delivery_channel?: OtpDeliveryChannel;
  ip_address?: string;
  user_agent?: string;
};

type OtpDeliveryChannel = "both" | "whatsapp" | "telegram";

type OtpResponse = {
  success: boolean;
  code?: string;
  message: string;
  expires_in_minutes?: number;
  whatsapp_status?: number;
  whatsapp_body?: string;
};

const OTP_LENGTH = 4;
const OTP_EXPIRES_MINUTES = 10;
const OTP_MIN_SECONDS_BETWEEN = 15;
const OTP_MAX_ATTEMPTS = 10;
const DEFAULT_OTP_DELIVERY_CHANNEL: OtpDeliveryChannel = "both";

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

function isOtpDeliveryChannel(value: unknown): value is OtpDeliveryChannel {
  return value === "both" || value === "whatsapp" || value === "telegram";
}

function isLocalhostHostname(hostname: string) {
  const normalized = hostname.trim().toLowerCase();
  return normalized === "localhost" || normalized === "127.0.0.1" ||
    normalized === "::1";
}

function getHostnameFromHeader(value: string | null) {
  if (!value) return "";

  const headerValue = value.split(",")[0]?.trim() ?? "";
  if (!headerValue) return "";

  if (headerValue.startsWith("http://") || headerValue.startsWith("https://")) {
    try {
      return new URL(headerValue).hostname;
    } catch {
      return "";
    }
  }

  if (headerValue.startsWith("[::1]")) return "::1";
  if (headerValue === "::1") return "::1";
  return headerValue.split(":")[0] ?? "";
}

function isLocalhostHeader(value: string | null) {
  const hostname = getHostnameFromHeader(value);
  return hostname ? isLocalhostHostname(hostname) : false;
}

function isLocalhostRequest(req: Request) {
  return isLocalhostHeader(req.headers.get("origin")) ||
    isLocalhostHeader(req.headers.get("referer")) ||
    isLocalhostHeader(req.headers.get("host")) ||
    isLocalhostHeader(req.headers.get("x-forwarded-host"));
}

function generateOtp(length: number) {
  let otp = "";
  for (let i = 0; i < length; i += 1) {
    otp += Math.floor(Math.random() * 10).toString();
  }
  if (otp[0] === "0") {
    otp = "1" + otp.substring(1);
  }
  return otp;
}

async function hashOtp(otp: string, salt: string) {
  const payload = new TextEncoder().encode(`${otp}:${salt}`);
  const digest = await crypto.subtle.digest("SHA-256", payload);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

class WhatsAppSender {
  private apiUrl: string;
  private apiToken: string;

  constructor() {
    this.apiUrl = Deno.env.get("WHATSAPP_API_URL") ?? "";
    this.apiToken = Deno.env.get("WHATSAPP_API_TOKEN") ?? "";
  }

  isConfigured() {
    return this.apiUrl.length > 0 && this.apiToken.length > 0;
  }

  async sendMessage(phone: string, message: string) {
    if (!this.isConfigured()) {
      return { ok: false, error: "whatsapp_not_configured" };
    }

    const body = {
      number: phone,
      text: message,
    };

    try {
      const response = await fetch(this.apiUrl, {
        method: "POST",
        headers: {
          apikey: this.apiToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const responseText = await response.text().catch(() => "");
        let responseJson: unknown;
        try {
          responseJson = responseText ? JSON.parse(responseText) : undefined;
        } catch {
          responseJson = undefined;
        }
        console.error("WhatsApp send failed", {
          status: response.status,
          body: responseText,
        });
        return {
          ok: false,
          error: "whatsapp_send_failed",
          status: response.status,
          body: responseText,
          json: responseJson,
        };
      }

      return { ok: true };
    } catch {
      return { ok: false, error: "whatsapp_send_failed" };
    }
  }

  async sendOtp(phone: string, otp: string) {
    const message = `Your verification code is: ${otp}`;
    return this.sendMessage(phone, message);
  }
}

async function requestPhoneOtp(
  phone: string,
  deliveryChannel: OtpDeliveryChannel,
  ipAddress?: string,
  userAgent?: string,
): Promise<OtpResponse> {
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

  const { data: userByPhone } = await supabase
    .from("users")
    .select("id")
    .in("phone", phoneCandidates)
    .maybeSingle();

  if (!userByPhone) {
    return {
      success: false,
      code: "user_not_found",
      message: "User not found",
    };
  }

  const { data: latestOtp } = await supabase
    .from("phone_otps")
    .select("created_at")
    .eq("phone", normalizedPhone)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (latestOtp?.created_at) {
    const lastSent = new Date(latestOtp.created_at).getTime();
    if (Date.now() - lastSent < OTP_MIN_SECONDS_BETWEEN * 1000) {
      return {
        success: false,
        code: "otp_rate_limited",
        message: "OTP requested too recently",
      };
    }
  }

  await supabase
    .from("phone_otps")
    .update({ status: "EXPIRED" })
    .eq("phone", normalizedPhone)
    .eq("status", "PENDING");

  const otp = generateOtp(OTP_LENGTH);
  const salt = crypto.randomUUID();
  const otpHash = await hashOtp(otp, salt);
  const expiresAt = new Date(
    Date.now() + OTP_EXPIRES_MINUTES * 60 * 1000,
  ).toISOString();

  await supabase.from("phone_otps").insert({
    phone: normalizedPhone,
    code_hash: otpHash,
    code_salt: salt,
    status: "PENDING",
    attempts: 0,
    max_attempts: OTP_MAX_ATTEMPTS,
    expires_at: expiresAt,
    ip_address: ipAddress,
    user_agent: userAgent,
    created_at: new Date().toISOString(),
  });

  if (deliveryChannel !== "whatsapp") {
    const telegramSender = new TelegramSender();
    const telegramResult = await telegramSender.sendMessage(
      [
        "OTP login code",
        `Phone: ${normalizedPhone}`,
        `OTP: ${otp}`,
        `Expires in: ${OTP_EXPIRES_MINUTES} minutes`,
      ].join("\n"),
    );

    if (!telegramResult.ok) {
      if (deliveryChannel === "telegram") {
        await supabase
          .from("phone_otps")
          .update({ status: "FAILED" })
          .eq("phone", normalizedPhone)
          .eq("code_hash", otpHash);

        return {
          success: false,
          code: telegramResult.error,
          message: "Failed to send OTP",
        };
      }

      if (telegramResult.error !== "telegram_disabled") {
        console.error("Telegram OTP notification failed", {
          phone: normalizedPhone,
          error: telegramResult.error,
          status: telegramResult.status,
        });
      }
    }
  }

  if (deliveryChannel === "telegram") {
    return {
      success: true,
      message: "OTP sent",
      expires_in_minutes: OTP_EXPIRES_MINUTES,
    };
  }

  const sender = new WhatsAppSender();
  const sendResult = await sender.sendOtp(normalizedPhone, otp);

  if (!sendResult.ok) {
    await supabase
      .from("phone_otps")
      .update({ status: "FAILED" })
      .eq("phone", normalizedPhone)
      .eq("code_hash", otpHash);

    const notOnWhatsApp =
      typeof sendResult.json === "object" &&
      sendResult.json !== null &&
      "response" in sendResult.json &&
      typeof (sendResult.json as Record<string, unknown>).response ===
      "object" &&
      (sendResult.json as Record<string, unknown>).response !== null &&
      "message" in
      ((sendResult.json as Record<string, unknown>).response as Record<
        string,
        unknown
      >) &&
      Array.isArray(
        (
          (sendResult.json as Record<string, unknown>).response as Record<
            string,
            unknown
          >
        ).message,
      ) &&
      (
        (
          (sendResult.json as Record<string, unknown>).response as Record<
            string,
            unknown
          >
        ).message as Array<{ exists?: boolean }>
      ).some((entry) => entry?.exists === false);

    return {
      success: false,
      code: notOnWhatsApp ? "whatsapp_not_registered" : sendResult.error,
      message: notOnWhatsApp
        ? "Phone number is not registered on WhatsApp"
        : "Failed to send OTP",
      whatsapp_status: sendResult.status,
      whatsapp_body: sendResult.body,
    };
  }

  return {
    success: true,
    message: "OTP sent",
    expires_in_minutes: OTP_EXPIRES_MINUTES,
  };
}

const handler = async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const { phone, delivery_channel, ip_address, user_agent } =
      (await req.json()) as RequestBody;

    if (!phone) {
      return new Response(
        JSON.stringify({
          success: false,
          code: "phone_required",
          message: "Phone is required",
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
    const requestedDeliveryChannel = isOtpDeliveryChannel(delivery_channel)
      ? delivery_channel
      : DEFAULT_OTP_DELIVERY_CHANNEL;
    const deliveryChannel = isLocalhostRequest(req)
      ? requestedDeliveryChannel
      : DEFAULT_OTP_DELIVERY_CHANNEL;

    const result = await requestPhoneOtp(
      phone,
      deliveryChannel,
      clientIp,
      clientUserAgent,
    );

    return new Response(JSON.stringify(result), {
      status: 200, // Always return 200 so client can read "success: false" and "code"
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("request_phone_otp error:", error);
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
