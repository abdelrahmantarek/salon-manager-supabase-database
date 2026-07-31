import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders } from "../_shared/cors.ts";
import { sql } from "../_shared/database.ts";
import { Logger } from "../_shared/logger.ts";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PLATFORMS = new Set(["web", "ios", "android"]);
const requestWindows = new Map<string, { count: number; resetAt: number }>();

type Claims = {
  app_metadata?: { tenant_id?: unknown };
  session_id?: unknown;
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function getBearerToken(request: Request): string | null {
  const match = (request.headers.get("authorization") ?? "").match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

function decodeClaims(token: string): Claims | null {
  try {
    const encoded = token.split(".")[1];
    if (!encoded) return null;
    const base64 = encoded.replaceAll("-", "+").replaceAll("_", "/");
    return JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))) as Claims;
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
  return current.count > 30;
}

const handler = async (request: Request): Promise<Response> => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ code: "method_not_allowed" }, 405);

  const accessToken = getBearerToken(request);
  if (!accessToken) return json({ code: "unauthorized" }, 401);

  const body = await request.json().catch(() => null) as {
    branch_id?: unknown;
    device_id?: unknown;
    platform?: unknown;
    token?: unknown;
  } | null;
  const fcmToken = typeof body?.token === "string" ? body.token.trim() : "";
  const deviceId = body?.device_id;
  const platform = body?.platform;
  const branchId = body?.branch_id;
  if (
    fcmToken.length < 20 || fcmToken.length > 4096 ||
    typeof deviceId !== "string" || !UUID_PATTERN.test(deviceId) ||
    typeof platform !== "string" || !PLATFORMS.has(platform) ||
    (branchId != null && (typeof branchId !== "string" || !UUID_PATTERN.test(branchId)))
  ) {
    return json({ code: "invalid_request" }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data, error } = await supabase.auth.getUser(accessToken);
  if (error || !data.user) return json({ code: error?.code ?? "unauthorized" }, 401);
  if (isRateLimited(data.user.id)) return json({ code: "rate_limited" }, 429);

  const claims = decodeClaims(accessToken);
  const sessionId = claims?.session_id;
  const tenantId = claims?.app_metadata?.tenant_id;
  if (
    typeof sessionId !== "string" || !UUID_PATTERN.test(sessionId) ||
    typeof tenantId !== "string" || !UUID_PATTERN.test(tenantId)
  ) {
    return json({ code: "invalid_session_context" }, 401);
  }

  if (branchId) {
    const branches = await sql`
      select id from public.branches
       where id = ${branchId} and tenant_id = ${tenantId}
       limit 1
    `;
    if (branches.length !== 1) return json({ code: "invalid_branch" }, 403);
  }

  try {
    await sql`
      insert into public.user_push_tokens
        (user_id, tenant_id, branch_id, session_id, device_id, token, platform,
         first_seen_at, last_seen_at, revoked_at)
      values
        (${data.user.id}, ${tenantId}, ${branchId ?? null}, ${sessionId},
         ${deviceId}, ${fcmToken}, ${platform}, now(), now(), null)
      on conflict (token) do update
        set user_id = excluded.user_id,
            tenant_id = excluded.tenant_id,
            branch_id = excluded.branch_id,
            session_id = excluded.session_id,
            device_id = excluded.device_id,
            platform = excluded.platform,
            last_seen_at = now(),
            revoked_at = null,
            updated_at = now()
    `;
    await sql`
      update public.user_push_tokens
         set revoked_at = now(), updated_at = now()
       where user_id = ${data.user.id}
         and device_id = ${deviceId}
         and token <> ${fcmToken}
         and revoked_at is null
    `;
    await sql`
      update public.user_push_tokens p
         set revoked_at = now(), updated_at = now()
       where p.user_id = ${data.user.id}
         and p.revoked_at is null
         and not exists (
           select 1 from auth.sessions s where s.id = p.session_id
         )
    `;
    Logger.info("FCM token registered", {
      platform,
      sessionId,
      userId: data.user.id,
    });
    return json({ success: true });
  } catch (registerError) {
    Logger.error("FCM token registration failed", {
      error: registerError instanceof Error ? registerError.message : String(registerError),
      userId: data.user.id,
    });
    return json({ code: "fcm_registration_failed" }, 500);
  }
};

export default handler;
