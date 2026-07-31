import { createClient } from "jsr:@supabase/supabase-js@2";
import { SignJWT, importPKCS8 } from "https://deno.land/x/jose@v4.14.4/index.ts";
import { corsHeaders } from "../_shared/cors.ts";
import { sql } from "../_shared/database.ts";
import { Logger } from "../_shared/logger.ts";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const requestWindows = new Map<string, { count: number; resetAt: number }>();

type Claims = {
  app_metadata?: { tenant_id?: unknown };
};

type FcmSendResult = {
  invalidToken: boolean;
  ok: boolean;
};

type PushTokenRow = {
  id: string;
  token: string;
};

type TokenDeliveryResult = {
  id: string;
  result: FcmSendResult;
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

function normalizeData(value: unknown): Record<string, string> | null {
  if (value == null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 30) return null;
  const normalized: Record<string, string> = {};
  for (const [key, item] of entries) {
    if (!key || key.length > 128) return null;
    const stringValue = typeof item === "string" ? item : JSON.stringify(item);
    if (stringValue.length > 2048) return null;
    normalized[key] = stringValue;
  }
  return normalized;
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

async function getFirebaseAccessToken(): Promise<{
  accessToken: string;
  projectId: string;
} | null> {
  const raw = Deno.env.get("FIREBASE_SERVICE_ACCOUNT_JSON");
  if (!raw) return null;
  const serviceAccount = JSON.parse(raw) as {
    client_email?: string;
    private_key?: string;
    project_id?: string;
  };
  if (!serviceAccount.client_email || !serviceAccount.private_key || !serviceAccount.project_id) {
    return null;
  }

  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({
    scope: "https://www.googleapis.com/auth/firebase.messaging",
  })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(serviceAccount.client_email)
    .setSubject(serviceAccount.client_email)
    .setAudience("https://oauth2.googleapis.com/token")
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(await importPKCS8(serviceAccount.private_key.replace(/\\n/g, "\n"), "RS256"));

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!response.ok) return null;
  const payload = await response.json() as { access_token?: unknown };
  return typeof payload.access_token === "string"
    ? { accessToken: payload.access_token, projectId: serviceAccount.project_id }
    : null;
}

async function sendFcmMessage(params: {
  accessToken: string;
  body: string;
  data: Record<string, string>;
  includeNotification: boolean;
  projectId: string;
  target: { token: string } | { topic: string };
  title: string;
}): Promise<FcmSendResult> {
  const messagePayload: Record<string, unknown> = {
    ...params.target,
    data: params.data,
  };
  if (params.includeNotification) {
    messagePayload.notification = { title: params.title, body: params.body };
  } else {
    messagePayload.android = { priority: "HIGH" };
    messagePayload.apns = {
      headers: { "apns-priority": "5" },
      payload: { aps: { "content-available": 1 } },
    };
  }

  const response = await fetch(
    `https://fcm.googleapis.com/v1/projects/${params.projectId}/messages:send`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.accessToken}`,
      },
      body: JSON.stringify({
        message: messagePayload,
      }),
    },
  );
  if (response.ok) return { invalidToken: false, ok: true };

  const payload = await response.json().catch(() => null);
  const serialized = JSON.stringify(payload ?? {}).toUpperCase();
  const invalidToken = response.status === 404 ||
    serialized.includes("UNREGISTERED") ||
    serialized.includes("INVALID_ARGUMENT");
  return { invalidToken, ok: false };
}

const handler = async (request: Request): Promise<Response> => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ code: "method_not_allowed" }, 405);

  const callerToken = getBearerToken(request);
  if (!callerToken) return json({ code: "unauthorized" }, 401);
  const payload = await request.json().catch(() => null) as {
    body?: unknown;
    data?: unknown;
    include_notification?: unknown;
    title?: unknown;
    topic?: unknown;
    user_id?: unknown;
  } | null;
  const title = typeof payload?.title === "string" ? payload.title.trim() : "";
  const body = typeof payload?.body === "string" ? payload.body.trim() : "";
  const includeNotification = payload?.include_notification !== false;
  const topic = typeof payload?.topic === "string" ? payload.topic.trim() : null;
  const targetUserId = typeof payload?.user_id === "string" ? payload.user_id : null;
  const data = normalizeData(payload?.data);
  if (
    !title || title.length > 200 || !body || body.length > 2000 || data == null ||
    (topic == null && targetUserId == null) || (topic != null && targetUserId != null) ||
    (targetUserId != null && !UUID_PATTERN.test(targetUserId)) ||
    (topic != null && (topic.length > 900 || !/^[a-zA-Z0-9-_.~%]+$/.test(topic)))
  ) {
    return json({ code: "invalid_request" }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: callerData, error: callerError } = await supabase.auth.getUser(callerToken);
  if (callerError || !callerData.user) {
    return json({ code: callerError?.code ?? "unauthorized" }, 401);
  }
  if (isRateLimited(callerData.user.id)) return json({ code: "rate_limited" }, 429);

  const tenantId = decodeClaims(callerToken)?.app_metadata?.tenant_id;
  if (typeof tenantId !== "string" || !UUID_PATTERN.test(tenantId)) {
    return json({ code: "invalid_tenant_context" }, 403);
  }
  const isSelfSend = targetUserId === callerData.user.id;
  let canSendShiftSettlementTopic = false;
  let canSendLeaveRequestTopic = false;
  if (topic && data.type === "shift_settlement_handover") {
    const settlementId = data.settlement_id;
    if (UUID_PATTERN.test(settlementId ?? "")) {
      const settlementAccess = await sql`
        select exists (
          select 1
            from public.shift_settlements ss
            join public.cash_shifts cs
              on cs.id = ss.shift_id
             and cs.tenant_id = ss.tenant_id
            join public.tenants t
              on t.id = ss.tenant_id
           where ss.id = ${settlementId}
             and ss.tenant_id = ${tenantId}
             and ${topic} in (
               'user_' || regexp_replace(t.owner_id::text, '[^a-zA-Z0-9\\-_.~%]', '_', 'g'),
               'handover_cashier_' || regexp_replace(cs.cashier_user_id::text, '[^a-zA-Z0-9\\-_.~%]', '_', 'g'),
               'handover_receipts_branch_' || regexp_replace(ss.branch_id::text, '[^a-zA-Z0-9\\-_.~%]', '_', 'g'),
               'handover_management_branch_' || regexp_replace(ss.branch_id::text, '[^a-zA-Z0-9\\-_.~%]', '_', 'g')
             )
             and (
               cs.cashier_user_id = ${callerData.user.id}
               or cs.closed_by = ${callerData.user.id}
               or exists (
                 select 1
                   from public.staff s
                  where s.tenant_id = ss.tenant_id
                    and s.user_id = ${callerData.user.id}
                    and s.is_active = true
                    and lower(coalesce(s.role, '')) in ('owner', 'manager', 'admin')
               )
               or exists (
                 select 1
                   from public.permissions p
                  where p.tenant_id = ss.tenant_id
                    and p.user_id = ${callerData.user.id}
                    and (
                      coalesce(p.handover_receipts_read, false)
                      or coalesce(p.handover_receipts_write, false)
                      or coalesce(p.handover_receipts_delete, false)
                    )
               )
             )
        ) as allowed
      `;
      canSendShiftSettlementTopic = settlementAccess[0]?.allowed === true;
    }
  }
  if (topic && data.type === "employee_leave_request") {
    const requestId = data.request_id;
    if (UUID_PATTERN.test(requestId ?? "")) {
      const leaveRequestAccess = await sql`
        select exists (
          select 1
            from public.employee_leave_requests r
            left join public.tenants t
              on t.id = r.tenant_id
           where r.id = ${requestId}
             and r.tenant_id = ${tenantId}
             and ${topic} in (
               'leave_requests_branch_' || regexp_replace(r.branch_id::text, '[^a-zA-Z0-9\\-_.~%]', '_', 'g'),
               'leave_requester_' || regexp_replace(r.requested_by::text, '[^a-zA-Z0-9\\-_.~%]', '_', 'g')
             )
             and (
               r.requested_by = ${callerData.user.id}
               or t.owner_id = ${callerData.user.id}
               or exists (
                 select 1
                   from public.staff s
                  where s.tenant_id = r.tenant_id
                    and s.user_id = ${callerData.user.id}
                    and s.is_active = true
                    and lower(coalesce(s.role, '')) in ('owner', 'manager', 'admin')
               )
               or exists (
                 select 1
                   from public.permissions p
                  where p.tenant_id = r.tenant_id
                    and p.user_id = ${callerData.user.id}
                    and (
                      coalesce(p.leaves_read, false)
                      or coalesce(p.leaves_write, false)
                      or coalesce(p.leaves_delete, false)
                    )
               )
             )
        ) as allowed
      `;
      canSendLeaveRequestTopic = leaveRequestAccess[0]?.allowed === true;
    }
  }
  const privileged = await sql`
    select exists (
      select 1 from public.tenants t
       where t.id = ${tenantId} and t.owner_id = ${callerData.user.id}
      union all
      select 1 from public.staff s
       where s.tenant_id = ${tenantId}
         and s.user_id = ${callerData.user.id}
         and s.is_active = true
         and lower(coalesce(s.role, '')) in ('owner', 'manager')
    ) as allowed
  `;
  const canSendToOthers = privileged[0]?.allowed === true;
  if (
    !isSelfSend &&
    !canSendToOthers &&
    !canSendShiftSettlementTopic &&
    !canSendLeaveRequestTopic
  ) {
    return json({ code: "forbidden" }, 403);
  }

  const firebaseAuth = await getFirebaseAccessToken();
  if (!firebaseAuth) return json({ code: "fcm_not_configured" }, 500);

  if (topic) {
    const result = await sendFcmMessage({
      ...firebaseAuth,
      body,
      data,
      includeNotification,
      target: { topic },
      title,
    });
    return result.ok
      ? json({ success: true, sent: 1, failed: 0 })
      : json({ code: "fcm_send_failed" }, 502);
  }

  const tokenRows = await sql`
    select p.id, p.token
      from public.user_push_tokens p
      join auth.sessions s on s.id = p.session_id and s.user_id = p.user_id
     where p.user_id = ${targetUserId}
       and p.tenant_id = ${tenantId}
       and p.revoked_at is null
     order by p.last_seen_at desc
     limit 50
  ` as PushTokenRow[];
  if (tokenRows.length === 0) {
    return json({ success: true, sent: 0, failed: 0, code: "no_registered_devices" });
  }

  const results: TokenDeliveryResult[] = await Promise.all(tokenRows.map(async (row) => ({
    id: row.id,
    result: await sendFcmMessage({
      ...firebaseAuth,
      body,
      data,
      includeNotification,
      target: { token: row.token },
      title,
    }),
  })));
  const invalidIds = results.filter((item) => item.result.invalidToken).map((item) => item.id);
  if (invalidIds.length > 0) {
    await sql`
      update public.user_push_tokens
         set revoked_at = now(), updated_at = now()
       where id in ${sql(invalidIds)}
    `;
  }
  const sent = results.filter((item) => item.result.ok).length;
  const failed = results.length - sent;
  Logger.info("FCM user delivery completed", {
    failed,
    sent,
    targetUserId,
    tenantId,
  });
  return sent > 0
    ? json({ success: true, sent, failed })
    : json({ code: "fcm_send_failed", sent, failed }, 502);
};

export default handler;
