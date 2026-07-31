export class WhatsAppSender {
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
      console.warn(
        "WhatsApp not configured (missing WHATSAPP_API_URL or WHATSAPP_API_TOKEN)",
      );
      return { ok: false, error: "whatsapp_not_configured" };
    }

    // Normalize phone number (strip non-digits, ensure + prefix if needed by provider)
    // The previous implementation had a normalize function only stripping non-digits/plus.
    // Provider might expect +1234567890.
    const normalizedPhone = phone.replace(/[^\+0-9]/g, "");

    const body = {
      number: normalizedPhone,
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
    } catch (error) {
      console.error("WhatsApp send error", error);
      return { ok: false, error: "whatsapp_send_failed" };
    }
  }
}
