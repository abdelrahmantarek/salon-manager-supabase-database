import {
  SignJWT,
  importPKCS8,
} from "https://deno.land/x/jose@v4.14.4/index.ts";

export class FcmSender {
  private serviceAccount: any;

  constructor() {
    const jsonContext = Deno.env.get("FIREBASE_SERVICE_ACCOUNT_JSON");
    if (jsonContext) {
      try {
        this.serviceAccount = JSON.parse(jsonContext);
      } catch (e) {
        console.error("Failed to parse FIREBASE_SERVICE_ACCOUNT_JSON", e);
      }
    }
  }

  isConfigured() {
    return !!this.serviceAccount;
  }

  private async getAccessToken() {
    if (!this.isConfigured()) return null;

    const clientEmail = this.serviceAccount.client_email;
    const privateKeyRaw = this.serviceAccount.private_key;

    if (!clientEmail || !privateKeyRaw) {
      console.error("Missing client_email or private_key in service account");
      return null;
    }

    const privateKey = privateKeyRaw.replace(/\\n/g, "\n");
    const now = Math.floor(Date.now() / 1000);

    const jwt = await new SignJWT({
      scope: "https://www.googleapis.com/auth/firebase.messaging",
    })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(clientEmail)
      .setSubject(clientEmail)
      .setAudience("https://oauth2.googleapis.com/token")
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(await importPKCS8(privateKey, "RS256"));

    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: jwt,
      }),
    });

    if (!tokenResponse.ok) {
      console.error("Failed to fetch access token", await tokenResponse.text());
      return null;
    }

    const tokenJson = await tokenResponse.json();
    return tokenJson.access_token;
  }

  async sendToTopic(
    topic: string,
    title: string,
    body: string,
    data?: Record<string, string>,
    options?: { includeNotification?: boolean },
  ) {
    if (!this.isConfigured()) {
      console.warn(
        "FCM not configured (missing FIREBASE_SERVICE_ACCOUNT_JSON)",
      );
      return { ok: false, error: "fcm_not_configured" };
    }

    const accessToken = await this.getAccessToken();
    if (!accessToken) {
      return { ok: false, error: "fcm_token_failed" };
    }

    const projectId = this.serviceAccount.project_id;
    try {
      const response = await fetch(
        `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            message: {
              topic,
              notification: options?.includeNotification === false
                ? undefined
                : { title, body },
              data: data ?? {},
            },
          }),
        },
      );

      if (!response.ok) {
        const text = await response.text();
        console.error("FCM send failed", {
          status: response.status,
          body: text,
        });
        return { ok: false, error: "fcm_send_failed", body: text };
      }

      return { ok: true, result: await response.json() };
    } catch (error) {
      console.error("FCM send error", error);
      return { ok: false, error: "fcm_send_failed" };
    }
  }

  async sendDataToTopic(topic: string, data?: Record<string, string>) {
    return this.sendToTopic(topic, "", "", data, {
      includeNotification: false,
    });
  }
}
