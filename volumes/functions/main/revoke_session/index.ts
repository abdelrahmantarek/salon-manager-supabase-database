import { create, getNumericDate } from "https://deno.land/x/djwt@v2.8/mod.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders } from "../_shared/cors.ts";
import { sql } from "../_shared/database.ts";
import { Logger } from "../_shared/logger.ts";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const requestWindows = new Map<string, { count: number; resetAt: number }>();

type JwtClaims = {
  app_metadata?: Record<string, unknown>;
  session_id?: string;
  user_metadata?: Record<string, unknown>;
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function getBearerToken(request: Request): string | null {
  const authorization = request.headers.get("authorization") ?? "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

function decodeClaims(token: string): JwtClaims | null {
  try {
    const encoded = token.split(".")[1];
    if (!encoded) return null;
    const base64 = encoded.replaceAll("-", "+").replaceAll("_", "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    return JSON.parse(atob(padded)) as JwtClaims;
  } catch {
    return null;
  }
}

function isRateLimited(userId: string): boolean {
  const now = Date.now();
  const current = requestWindows.get(userId);
  if (!current || current.resetAt <= now) {
    requestWindows.set(userId, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  current.count += 1;
  return current.count > 10;
}

async function createTargetSessionToken(params: {
  appMetadata: Record<string, unknown>;
  email: string | undefined;
  sessionId: string;
  userId: string;
  userMetadata: Record<string, unknown>;
}): Promise<string> {
  const jwtSecret = Deno.env.get("JWT_SECRET");
  if (!jwtSecret) throw new Error("JWT_SECRET is not configured");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(jwtSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  return await create(
    { alg: "HS256", type: "JWT" },
    {
      aud: "authenticated",
      exp: getNumericDate(60),
      iat: getNumericDate(0),
      sub: params.userId,
      email: params.email,
      role: "authenticated",
      app_metadata: params.appMetadata,
      user_metadata: params.userMetadata,
      session_id: params.sessionId,
    },
    key,
  );
}

const handler = async (request: Request): Promise<Response> => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ code: "method_not_allowed" }, 405);

  const accessToken = getBearerToken(request);
  if (!accessToken) return json({ code: "unauthorized" }, 401);

  const body = await request.json().catch(() => null) as { session_id?: unknown } | null;
  const targetSessionId = body?.session_id;
  if (typeof targetSessionId !== "string" || !UUID_PATTERN.test(targetSessionId)) {
    return json({ code: "invalid_session_id" }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceRoleKey) return json({ code: "server_not_configured" }, 500);

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: userData, error: userError } = await supabase.auth.getUser(accessToken);
  if (userError || !userData.user) {
    return json({ code: userError?.code ?? "unauthorized" }, 401);
  }

  const user = userData.user;
  if (isRateLimited(user.id)) return json({ code: "rate_limited" }, 429);

  const claims = decodeClaims(accessToken);
  if (!claims?.session_id) return json({ code: "current_session_missing" }, 401);
  if (claims.session_id === targetSessionId) {
    return json({ code: "cannot_revoke_current_session" }, 400);
  }

  const targetSessions = await sql`
    select id
      from auth.sessions
     where id = ${targetSessionId}
       and user_id = ${user.id}
     limit 1
  `;
  if (targetSessions.length !== 1) return json({ code: "session_not_found" }, 404);

  try {
    const targetToken = await createTargetSessionToken({
      appMetadata: claims.app_metadata ?? user.app_metadata ?? {},
      email: user.email,
      sessionId: targetSessionId,
      userId: user.id,
      userMetadata: claims.user_metadata ?? user.user_metadata ?? {},
    });
    const logoutResponse = await fetch(`${supabaseUrl}/auth/v1/logout?scope=local`, {
      method: "POST",
      headers: {
        apikey: serviceRoleKey,
        authorization: `Bearer ${targetToken}`,
      },
    });
    if (!logoutResponse.ok) {
      const errorPayload = await logoutResponse.json().catch(() => null);
      Logger.error("target session logout failed", {
        status: logoutResponse.status,
        code: errorPayload && typeof errorPayload === "object"
          ? (errorPayload as { code?: unknown }).code
          : undefined,
      });
      return json({ code: "auth_logout_failed" }, 502);
    }

    const remainingSessions = await sql`
      select id from auth.sessions where id = ${targetSessionId} limit 1
    `;
    if (remainingSessions.length !== 0) {
      return json({ code: "session_revocation_not_confirmed" }, 502);
    }

    await sql`
      update public.user_devices
         set revoked_at = now(), updated_at = now()
       where session_id = ${targetSessionId}
         and user_id = ${user.id}
    `;
    await sql`
      update public.user_push_tokens
         set revoked_at = now(), updated_at = now()
       where session_id = ${targetSessionId}
         and user_id = ${user.id}
    `;
    Logger.info("target session revoked", { userId: user.id, sessionId: targetSessionId });
    return json({ success: true, session_id: targetSessionId });
  } catch (error) {
    Logger.error("target session revocation failed", {
      error: error instanceof Error ? error.message : String(error),
      userId: user.id,
    });
    return json({ code: "session_revocation_failed" }, 500);
  }
};

export default handler;
