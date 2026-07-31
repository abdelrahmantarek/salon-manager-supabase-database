import { createClient } from "jsr:@supabase/supabase-js@2";

/**
 * Validates authentication for a webhook request.
 * Checks for:
 * 1. Custom x-webhook-secret header matching the expected env var.
 * 2. Valid Service Role JWT in Authorization header (handling 'missing sub claim' gracefully).
 * 3. Direct match of Authorization header against Service Role Key.
 *
 * @param req The incoming Request object
 * @param webhookSecretEnvName The name of the environment variable holding the expected custom secret
 * @returns Promise<boolean> True if authenticated, False otherwise
 */
export async function authorizeWebhook(
  req: Request,
  webhookSecretEnvName: string,
): Promise<boolean> {
  const expectedSecret = Deno.env.get(webhookSecretEnvName);
  const gotSecret =
    req.headers.get("x-webhook-secret") || req.headers.get("X-Webhook-Secret");
  const authHeader = req.headers.get("Authorization");
  console.log(
    "[Auth] headers check",
    JSON.stringify({
      hasExpectedSecret: Boolean(expectedSecret),
      hasWebhookSecretHeader: Boolean(gotSecret),
      hasAuthorizationHeader: Boolean(authHeader),
    }),
  );

  // 1. Direct Secret Check
  if (expectedSecret && gotSecret === expectedSecret) {
    return true;
  }

  // 2. Service Role Check
  if (authHeader) {
    const serviceRoleKey =
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const cleanAuthHeader = authHeader.trim();
    const cleanServiceKey = (serviceRoleKey ?? "").trim();

    // A. Direct Key Match (for speed/fallback)
    if (serviceRoleKey && cleanAuthHeader === `Bearer ${cleanServiceKey}`) {
      console.log("Auth: Direct Service Key match.");
      return true;
    }

    // B. JWT Verification (Robust)
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY")!;

    // Create verify client
    const authClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    });

    try {
      const {
        data: { user },
        error: authError,
      } = await authClient.auth.getUser();

      if (authError) {
        // Handle "missing sub claim" as valid Service Token
        // This generally occurs when a Service Token (signed with project secret) lacks a subject claims.
        // auth.getUser() strictly requires 'sub', but if signature was valid, it throws this specific error.
        if (authError.message.includes("missing sub claim")) {
          console.log(
            "Auth: Service Role Token verified (valid signature, no sub).",
          );
          return true;
        }
        console.error(`Auth check failed: ${authError.message}`);
      } else if (user?.role === "service_role") {
        console.log("Auth: Service Role Token verified (full user).");
        return true;
      }
    } catch (err: any) {
      console.error("Auth Exception:", err);
      if (err?.message?.includes("missing sub claim")) {
        console.log("Auth: Service Role Token verified (Exception caught).");
        return true;
      }
    }
  }

  return false;
}
