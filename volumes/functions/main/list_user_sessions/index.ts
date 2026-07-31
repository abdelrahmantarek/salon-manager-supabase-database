import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders } from "../_shared/cors.ts";
import { sql } from "../_shared/database.ts";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const requestWindows = new Map<string, { count: number; resetAt: number }>();

type JwtClaims = {
  session_id?: string;
};

type SessionRow = {
  id: string;
  created_at: string;
  updated_at: string;
  not_after: string | null;
  device_id: string | null;
  device_name: string | null;
  device_type: string | null;
  os_name: string | null;
  browser_name: string | null;
  ip_address: string | null;
  last_seen_at: string | null;
  revoked_at: string | null;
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
  return current.count > 30;
}

const handler = async (request: Request): Promise<Response> => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return json({ code: "method_not_allowed" }, 405);
  }

  const accessToken = getBearerToken(request);
  if (!accessToken) return json({ code: "unauthorized" }, 401);

  const currentSessionId = decodeClaims(accessToken)?.session_id;
  if (typeof currentSessionId !== "string" || !UUID_PATTERN.test(currentSessionId)) {
    return json({ code: "current_session_missing" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ code: "server_not_configured" }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: userData, error: userError } = await supabase.auth.getUser(accessToken);
  if (userError || !userData.user) {
    return json({ code: userError?.code ?? "unauthorized" }, 401);
  }

  if (isRateLimited(userData.user.id)) {
    return json({ code: "rate_limited" }, 429);
  }

  const rows = await sql<SessionRow[]>`
    select
      s.id,
      s.created_at::text,
      s.updated_at::text,
      s.not_after::text,
      d.device_id::text,
      d.device_name,
      d.device_type,
      d.os_name,
      d.browser_name,
      d.ip_address::text,
      d.last_seen_at::text,
      d.revoked_at::text
    from auth.sessions s
    left join public.user_devices d
      on d.session_id = s.id
     and d.user_id = s.user_id
    where s.user_id = ${userData.user.id}
    order by
      case when s.id = ${currentSessionId} then 0 else 1 end,
      coalesce(d.last_seen_at, s.updated_at) desc
    limit 100
  `;

  const now = Date.now();
  const sessions = rows.map((row) => ({
    sessionId: row.id,
    deviceId: row.device_id,
    deviceName: row.device_name,
    deviceType: row.device_type ?? "unknown",
    os: row.os_name,
    browser: row.browser_name,
    ipAddress: row.ip_address,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at ?? row.updated_at,
    isCurrent: row.id === currentSessionId,
    status: row.revoked_at
      ? "revoked"
      : row.not_after && Date.parse(row.not_after) <= now
      ? "expired"
      : "active",
  }));

  return json({ sessions });
};

export default handler;
