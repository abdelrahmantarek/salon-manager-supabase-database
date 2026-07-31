export type TelegramSendResult =
  | { ok: true }
  | {
      ok: false;
      error:
        | "telegram_not_configured"
        | "telegram_send_failed"
        | "telegram_disabled";
      status?: number;
      body?: string;
    };

export class TelegramSender {
  private botToken: string;
  private chatId: string;
  private enabled: boolean;

  constructor() {
    this.botToken = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
    this.chatId = Deno.env.get("TELEGRAM_CHAT_ID") ?? "";
    const enabledValue = (Deno.env.get("OTP_TELEGRAM_ENABLED") ?? "").toLowerCase();
    this.enabled = enabledValue !== "false";
  }

  isConfigured() {
    return this.botToken.length > 0 && this.chatId.length > 0;
  }

  isEnabled() {
    return this.enabled;
  }

  async sendMessage(message: string): Promise<TelegramSendResult> {
    if (!this.isEnabled()) {
      return { ok: false, error: "telegram_disabled" };
    }

    if (!this.isConfigured()) {
      console.warn("Telegram not configured (missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID)");
      return { ok: false, error: "telegram_not_configured" };
    }

    try {
      const response = await fetch(
        `https://api.telegram.org/bot${this.botToken}/sendMessage`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            chat_id: this.chatId,
            text: message,
            disable_web_page_preview: true,
          }),
        },
      );

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        console.error("Telegram send failed", {
          status: response.status,
          body,
        });
        return {
          ok: false,
          error: "telegram_send_failed",
          status: response.status,
          body,
        };
      }

      return { ok: true };
    } catch (error) {
      console.error("Telegram send error", error);
      return { ok: false, error: "telegram_send_failed" };
    }
  }
}
