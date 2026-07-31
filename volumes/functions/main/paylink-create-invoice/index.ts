import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders } from "../_shared/cors.ts";

type RequestBody = {
  appointment_id?: string;
  amount?: number;
  currency?: string;
  customer_name?: string;
  customer_mobile?: string;
  customer_email?: string;
  description?: string;
  locale?: string;
  callback_url?: string;
  return_url?: string;
};

type PaylinkAuthResult = {
  token: string;
  authPath: string;
};

const jsonHeaders = {
  ...corsHeaders,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

const parseJsonSafe = async (response: Response) => {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
};

const extractToken = (payload: unknown): string | null => {
  if (!payload || typeof payload !== "object") return null;
  const data = payload as Record<string, unknown>;
  const direct =
    data.id_token ??
    data.access_token ??
    data.token ??
    data.jwt ??
    null;
  if (typeof direct === "string" && direct.trim()) return direct;

  const nested = data.data;
  if (nested && typeof nested === "object") {
    const nestedData = nested as Record<string, unknown>;
    const nestedToken =
      nestedData.id_token ??
      nestedData.access_token ??
      nestedData.token ??
      null;
    if (typeof nestedToken === "string" && nestedToken.trim()) {
      return nestedToken;
    }
  }
  return null;
};

const extractPaymentUrl = (payload: unknown): string | null => {
  if (!payload || typeof payload !== "object") return null;
  const data = payload as Record<string, unknown>;

  const candidates = [
    data.payment_url,
    data.paymentUrl,
    data.invoice_url,
    data.invoiceUrl,
    data.url,
    data.gatewayUrl,
  ];

  for (const value of candidates) {
    if (typeof value === "string" && value.startsWith("http")) return value;
  }

  const nested = data.data;
  if (nested && typeof nested === "object") {
    const nestedData = nested as Record<string, unknown>;
    return extractPaymentUrl(nestedData);
  }

  return null;
};

const normalizeMobile = (mobile: string | undefined): string => {
  if (!mobile) return "";
  return mobile.replace(/[^\d+]/g, "");
};

const getEnv = (key: string, fallback = "") => Deno.env.get(key) ?? fallback;

const ensureAuthToken = async (
  baseUrl: string,
  apiId: string,
  secretKey: string,
): Promise<PaylinkAuthResult> => {
  const authPaths = [
    getEnv("PAYLINK_AUTH_PATH", "/api/auth"),
    "/api/getToken",
  ];

  const payloads = [
    { apiId, secretKey, persistToken: false },
    { apiId, secretKey },
    { api_id: apiId, secret_key: secretKey },
  ];

  for (const authPath of authPaths) {
    for (const payload of payloads) {
      try {
        const response = await fetch(`${baseUrl}${authPath}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        const json = await parseJsonSafe(response);
        const token = extractToken(json);
        if (response.ok && token) {
          return { token, authPath };
        }
      } catch {
        // try next candidate
      }
    }
  }

  throw new Error("PAYLINK_AUTH_FAILED");
};

const createInvoiceAtPaylink = async (
  baseUrl: string,
  token: string,
  payload: Record<string, unknown>,
) => {
  const createPaths = [
    getEnv("PAYLINK_CREATE_INVOICE_PATH", "/api/addInvoice"),
    "/api/payInvoice",
  ];

  let lastResponse: unknown = null;
  let lastStatus = 500;

  for (const createPath of createPaths) {
    try {
      const response = await fetch(`${baseUrl}${createPath}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });

      const json = await parseJsonSafe(response);
      const paymentUrl = extractPaymentUrl(json);
      if (response.ok && paymentUrl) {
        return {
          paymentUrl,
          providerTransactionId:
            typeof (json as Record<string, unknown>)?.transactionNo === "string"
              ? (json as Record<string, unknown>).transactionNo
              : null,
          responseJson: json,
        };
      }

      lastResponse = json;
      lastStatus = response.status;
    } catch (error) {
      lastResponse =
        error instanceof Error ? { message: error.message } : { message: String(error) };
      lastStatus = 500;
    }
  }

  return {
    error: "PAYLINK_CREATE_FAILED",
    status: lastStatus,
    payload: lastResponse,
  };
};

const handler = async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: jsonHeaders });
  }

  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ ok: false, error_code: "METHOD_NOT_ALLOWED", message: "Method not allowed" }),
      { status: 405, headers: jsonHeaders },
    );
  }

  try {
    const body = (await req.json()) as RequestBody;
    const appointmentId = body.appointment_id?.trim();
    if (!appointmentId) {
      return new Response(
        JSON.stringify({
          ok: false,
          error_code: "VALIDATION_ERROR",
          message: "appointment_id is required",
        }),
        { status: 400, headers: jsonHeaders },
      );
    }

    const supabaseUrl = getEnv("SUPABASE_URL");
    const serviceRoleKey = getEnv("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) {
      return new Response(
        JSON.stringify({
          ok: false,
          error_code: "CONFIG_ERROR",
          message: "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY",
        }),
        { status: 500, headers: jsonHeaders },
      );
    }

    const baseUrl = getEnv("PAYLINK_BASE_URL", "https://restpilot.paylink.sa");
    const apiId = getEnv("PAYLINK_API_ID");
    const secretKey = getEnv("PAYLINK_SECRET_KEY");
    if (!apiId || !secretKey) {
      return new Response(
        JSON.stringify({
          ok: false,
          error_code: "CONFIG_ERROR",
          message: "Missing PAYLINK_API_ID or PAYLINK_SECRET_KEY",
        }),
        { status: 500, headers: jsonHeaders },
      );
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false },
    });

    const { data: appointment, error: appointmentError } = await supabase
      .from("appointments")
      .select("id, client_name, client_phone, final_price, notes")
      .eq("id", appointmentId)
      .maybeSingle();

    if (appointmentError) {
      return new Response(
        JSON.stringify({
          ok: false,
          error_code: "DB_ERROR",
          message: "Failed to load appointment",
        }),
        { status: 500, headers: jsonHeaders },
      );
    }

    if (!appointment) {
      return new Response(
        JSON.stringify({ ok: false, error_code: "NOT_FOUND", message: "Appointment not found" }),
        { status: 404, headers: jsonHeaders },
      );
    }

    const amount = Number(body.amount ?? appointment.final_price ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) {
      return new Response(
        JSON.stringify({
          ok: false,
          error_code: "VALIDATION_ERROR",
          message: "amount must be greater than zero",
        }),
        { status: 400, headers: jsonHeaders },
      );
    }

    const customerName = body.customer_name?.trim() || appointment.client_name || "Customer";
    const customerMobile =
      normalizeMobile(body.customer_mobile || appointment.client_phone || "");
    const customerEmail = body.customer_email?.trim() || "test@example.com";
    const description =
      body.description?.trim() || `Appointment #${appointment.id.slice(0, 8).toUpperCase()}`;

    const appBaseUrl = getEnv("APP_BASE_URL", "http://localhost:3000");
    const callbackUrl = body.callback_url?.trim() || `${appBaseUrl}/payments/callback`;
    const returnUrl =
      body.return_url?.trim() || `${appBaseUrl}/invoice/print?id=${appointment.id}`;

    const auth = await ensureAuthToken(baseUrl, apiId, secretKey);

    const paylinkPayload: Record<string, unknown> = {
      amount,
      currency: body.currency?.trim() || "SAR",
      clientName: customerName,
      clientMobile: customerMobile,
      clientEmail: customerEmail,
      orderNumber: appointment.id,
      callBackUrl: callbackUrl,
      cancelUrl: returnUrl,
      note: description,
      products: [
        {
          title: description,
          price: amount,
          qty: 1,
        },
      ],
    };

    const created = await createInvoiceAtPaylink(baseUrl, auth.token, paylinkPayload);

    if ("error" in created) {
      return new Response(
        JSON.stringify({
          ok: false,
          error_code: "PAYLINK_CREATE_FAILED",
          message: "Failed to create Paylink invoice",
          details: created.payload,
        }),
        { status: created.status, headers: jsonHeaders },
      );
    }

    return new Response(
      JSON.stringify({
        ok: true,
        provider: "paylink",
        mode: "testing",
        payment_url: created.paymentUrl,
        transaction_id: created.providerTransactionId,
      }),
      { status: 200, headers: jsonHeaders },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal Error";
    return new Response(
      JSON.stringify({ ok: false, error_code: "INTERNAL_ERROR", message }),
      { status: 500, headers: jsonHeaders },
    );
  }
};

if (import.meta.main) {
  Deno.serve(handler);
}

export default handler;
