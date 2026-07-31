import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-whatsapp-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type RequestBody = {
  phone: string;
  message: string;
};

function normalizePhoneNumber(phone: string) {
  return phone.replace(/[^\+0-9]/g, "");
}

function isValidPhone(phone: string) {
  return /^\+[1-9]\d{1,14}$/.test(phone);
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
        console.error("WhatsApp send failed", {
          status: response.status,
          body: responseText,
        });
        return {
          ok: false,
          error: "whatsapp_send_failed",
          status: response.status,
          body: responseText,
        };
      }

      return { ok: true };
    } catch {
      return { ok: false, error: "whatsapp_send_failed" };
    }
  }
}

const handler = async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization") ?? "";
    const expectedSecret = Deno.env.get("WHATSAPP_SECRET") ?? "";
    const providedSecret =
      req.headers.get("x-whatsapp-secret") ||
      req.headers.get("X-Whatsapp-Secret") ||
      "";
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

    if (!supabaseUrl || !supabaseAnonKey) {
      return new Response(JSON.stringify({ ok: false, error: "missing_env" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const hasSecretAuth =
      expectedSecret.length > 0 && providedSecret === expectedSecret;

    if (!hasSecretAuth) {
      const supabase = createClient(supabaseUrl, supabaseAnonKey, {
        auth: { persistSession: false },
        global: {
          headers: { Authorization: authHeader },
        },
      });

      const { data: userData } = await supabase.auth.getUser();
      if (!userData?.user) {
        return new Response(
          JSON.stringify({ ok: false, error: "unauthorized" }),
          {
            status: 401,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          },
        );
      }
    }

    const { phone, message } = (await req.json()) as RequestBody;
    const normalizedPhone = normalizePhoneNumber(phone);

    if (!isValidPhone(normalizedPhone)) {
      return new Response(JSON.stringify({ ok: false, error: "invalid_phone" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const sender = new WhatsAppSender();
    const result = await sender.sendMessage(normalizedPhone, message);

    return new Response(JSON.stringify(result), {
      status: result.ok ? 200 : 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("send_invoice_whatsapp_error", error);
    return new Response(JSON.stringify({ ok: false, error: "internal_error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
};

if (import.meta.main) {
  Deno.serve(handler)
}

export default handler
