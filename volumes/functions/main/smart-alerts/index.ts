import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { createInAppNotification } from "../_shared/notifications.ts";
import { Logger } from "../_shared/logger.ts";

const DEFAULT_TIMEZONE = "Asia/Riyadh";
const LATE_THRESHOLD_MINUTES = 15;
const INACTIVE_CLIENT_DAYS = 60;
const BOOKING_DROP_THRESHOLD = 0.3; // 30%
const BOOKING_DROP_BASELINE = 5;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type TenantRow = {
  id: string;
  owner_id: string | null;
  status?: string | null;
};

type BusinessInfoRow = {
  time_zone?: string | null;
};

type StaffRow = {
  user_id: string | null;
  role?: string | null;
  is_active?: boolean | null;
};

type ProfileRow = {
  user_id: string;
  preferred_language?: string | null;
  notifications_enabled?: boolean | null;
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function unique<T>(items: T[]) {
  return Array.from(new Set(items));
}

function getDateString(date: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(date);
}

function getTimeMinutes(date: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const time = formatter.format(date);
  const [hour, minute] = time.split(":").map((v) => Number(v));
  return hour * 60 + minute;
}

function parseTimeToMinutes(value: string) {
  const raw = value.slice(0, 5);
  const [hour, minute] = raw.split(":").map((v) => Number(v));
  return hour * 60 + minute;
}

async function hasRecentNotification(
  supabase: ReturnType<typeof createClient>,
  tenantId: string,
  eventKey: string,
) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from("notifications")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("metadata->>event", eventKey)
    .gte("created_at", since)
    .limit(1);

  if (error) {
    Logger.warn("[SmartAlerts] dedupe query failed", { eventKey, error });
    return false;
  }

  return (data || []).length > 0;
}

async function getAdminRecipients(
  supabase: ReturnType<typeof createClient>,
  tenantId: string,
  ownerId?: string | null,
) {
  const { data: staff, error } = await supabase
    .from("staff")
    .select("user_id, role, is_active")
    .eq("tenant_id", tenantId)
    .eq("is_active", true);

  if (error) {
    Logger.warn("[SmartAlerts] staff fetch failed", { tenantId, error });
  }

  const staffAdmins = (staff || [])
    .filter((row: StaffRow) =>
      row.user_id && ["manager", "owner"].includes(row.role || "")
    )
    .map((row: StaffRow) => row.user_id as string);

  const allUserIds = unique(
    [ownerId, ...staffAdmins].filter(Boolean) as string[],
  );

  if (allUserIds.length === 0) return [];

  const { data: profiles, error: profileError } = await supabase
    .from("profiles")
    .select("user_id, preferred_language, notifications_enabled")
    .in("user_id", allUserIds);

  if (profileError) {
    Logger.warn("[SmartAlerts] profile fetch failed", { tenantId, profileError });
  }

  const profileList = profiles || [];
  return allUserIds.map((userId) => {
    const profile = profileList.find((p: ProfileRow) => p.user_id === userId);
    return {
      userId,
      preferredLanguage: profile?.preferred_language || "ar",
      notificationsEnabled: profile?.notifications_enabled ?? true,
    };
  }).filter((p) => p.notificationsEnabled);
}

function buildMessage(locale: string, key: string, payload: Record<string, any>) {
  const isAr = locale === "ar";

  if (key === "low_stock") {
    return isAr
      ? {
        title: "تنبيه مخزون منخفض",
        message: `لديك ${payload.count} عناصر منخفضة في المخزون. أبرز العناصر: ${payload.items}`,
      }
      : {
        title: "Low stock alert",
        message: `You have ${payload.count} low stock items. Top items: ${payload.items}`,
      };
  }

  if (key === "late_appointments") {
    return isAr
      ? {
        title: "تنبيه مواعيد متأخرة",
        message: `هناك ${payload.count} مواعيد متأخرة اليوم. أمثلة: ${payload.items}`,
      }
      : {
        title: "Late appointments alert",
        message: `There are ${payload.count} late appointments today. Examples: ${payload.items}`,
      };
  }

  if (key === "booking_drop") {
    return isAr
      ? {
        title: "انخفاض في الحجوزات",
        message: `الحجوزات اليوم أقل من الأسبوع الماضي (${payload.today} مقابل ${payload.lastWeek}).`,
      }
      : {
        title: "Booking drop",
        message: `Today bookings are down vs last week (${payload.today} vs ${payload.lastWeek}).`,
      };
  }

  if (key === "inactive_clients") {
    return isAr
      ? {
        title: "عملاء غير نشطين",
        message: `لديك ${payload.count} عملاء لم يزوروا منذ ${payload.days} يومًا.`,
      }
      : {
        title: "Inactive clients",
        message: `You have ${payload.count} clients inactive for ${payload.days} days.`,
      };
  }

  if (key === "idle_staff") {
    return isAr
      ? {
        title: "موظفون بدون مواعيد",
        message: `هناك ${payload.count} موظفين بدون مواعيد اليوم. أمثلة: ${payload.items}`,
      }
      : {
        title: "Staff without appointments",
        message: `There are ${payload.count} staff with no appointments today. Examples: ${payload.items}`,
      };
  }

  return {
    title: isAr ? "تنبيه" : "Alert",
    message: isAr ? "لديك تنبيه جديد." : "You have a new alert.",
  };
}

async function sendAlert(
  supabase: ReturnType<typeof createClient>,
  tenantId: string,
  recipients: { userId: string; preferredLanguage: string }[],
  eventKey: string,
  payload: Record<string, any>,
  actionUrl: string,
) {
  const isDuplicate = await hasRecentNotification(supabase, tenantId, eventKey);
  if (isDuplicate) {
    Logger.info("[SmartAlerts] skip duplicate", { tenantId, eventKey });
    return;
  }

  for (const recipient of recipients) {
    const { title, message } = buildMessage(recipient.preferredLanguage, eventKey, payload);
    await createInAppNotification(supabase, {
      userId: recipient.userId,
      title,
      message,
      type: "alert",
      entityType: "system",
      tenantId,
      actionUrl,
      metadata: { event: eventKey, payload },
    });
  }
}

const handler = async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    if (!supabaseUrl || !serviceKey) {
      return json({ ok: false, error: "missing_env" }, 500);
    }

    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false },
    });

    const { data: tenants, error } = await supabase
      .from("tenants")
      .select("id, owner_id, status");

    if (error) {
      Logger.error("[SmartAlerts] tenants fetch failed", { error });
      return json({ ok: false, error: "tenants_fetch_failed" }, 500);
    }

    const activeTenants = (tenants || []).filter((t: TenantRow) =>
      !t.status || t.status === "active"
    );

    for (const tenant of activeTenants) {
      const { data: businessInfo } = await supabase
        .from("business_info")
        .select("time_zone")
        .eq("tenant_id", tenant.id)
        .maybeSingle();

      const timeZone = (businessInfo as BusinessInfoRow | null)?.time_zone ||
        DEFAULT_TIMEZONE;
      const today = getDateString(new Date(), timeZone);
      const lastWeek = getDateString(
        new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
        timeZone,
      );

      const recipients = await getAdminRecipients(
        supabase,
        tenant.id,
        tenant.owner_id,
      );

      if (recipients.length === 0) continue;

      // 1) Low stock
      const { data: lowStockItemsRaw } = await supabase
        .from("inventory_items")
        .select("id, name, current_quantity, min_quantity")
        .eq("tenant_id", tenant.id)
        .eq("is_active", true)
        .limit(20);

      const lowStockItems = (lowStockItemsRaw || []).filter((item: any) => {
        const minQty = Number(item.min_quantity ?? 0);
        const currentQty = Number(item.current_quantity ?? 0);
        return minQty > 0 && currentQty <= minQty;
      });

      const lowStockCount = lowStockItems.length;
      if (lowStockCount > 0) {
        const itemsLabel = (lowStockItems || []).slice(0, 5)
          .map((item: any) =>
            `${item.name} (${item.current_quantity}/${item.min_quantity})`
          )
          .join("، ");
        await sendAlert(
          supabase,
          tenant.id,
          recipients,
          "low_stock",
          { count: lowStockCount, items: itemsLabel },
          "/inventory",
        );
      }

      // 2) Late appointments
      const { data: todayAppointments } = await supabase
        .from("appointments")
        .select("id, start_time, client_name")
        .eq("tenant_id", tenant.id)
        .eq("appointment_date", today)
        .in("status", ["pending", "confirmed"]);

      const nowMinutes = getTimeMinutes(new Date(), timeZone);
      const lateAppointments = (todayAppointments || []).filter((apt: any) => {
        const startMinutes = parseTimeToMinutes(apt.start_time || "00:00");
        return startMinutes + LATE_THRESHOLD_MINUTES <= nowMinutes;
      });

      if (lateAppointments.length > 0) {
        const itemsLabel = lateAppointments.slice(0, 5)
          .map((apt: any) => `${apt.client_name} ${apt.start_time}`)
          .join("، ");
        await sendAlert(
          supabase,
          tenant.id,
          recipients,
          "late_appointments",
          { count: lateAppointments.length, items: itemsLabel },
          "/calendar",
        );
      }

      // 3) Booking drop vs last week
      const { count: todayCount } = await supabase
        .from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenant.id)
        .eq("appointment_date", today)
        .neq("status", "cancelled");

      const { count: lastWeekCount } = await supabase
        .from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenant.id)
        .eq("appointment_date", lastWeek)
        .neq("status", "cancelled");

      if (
        (lastWeekCount || 0) >= BOOKING_DROP_BASELINE &&
        (todayCount || 0) <= (lastWeekCount || 0) * (1 - BOOKING_DROP_THRESHOLD)
      ) {
        await sendAlert(
          supabase,
          tenant.id,
          recipients,
          "booking_drop",
          { today: todayCount || 0, lastWeek: lastWeekCount || 0 },
          "/reports",
        );
      }

      // 4) Inactive clients
      const cutoff = new Date(Date.now() - INACTIVE_CLIENT_DAYS * 24 * 60 * 60 * 1000);
      const cutoffDate = getDateString(cutoff, timeZone);

      const { data: activeClients } = await supabase
        .from("clients")
        .select("id")
        .eq("tenant_id", tenant.id)
        .eq("is_active", true);

      const { data: recentAppointments } = await supabase
        .from("appointments")
        .select("client_id")
        .eq("tenant_id", tenant.id)
        .gte("appointment_date", cutoffDate)
        .lte("appointment_date", today);

      const recentClientIds = new Set(
        (recentAppointments || []).map((row: any) => row.client_id),
      );

      const inactiveCount = (activeClients || []).filter((c: any) =>
        !recentClientIds.has(c.id)
      ).length;

      if (inactiveCount >= 5) {
        await sendAlert(
          supabase,
          tenant.id,
          recipients,
          "inactive_clients",
          { count: inactiveCount, days: INACTIVE_CLIENT_DAYS },
          "/clients",
        );
      }

      // 5) Staff without appointments today
      const { data: staffList } = await supabase
        .from("staff_full_info")
        .select("staff_id, name, is_active, tenant_id")
        .eq("tenant_id", tenant.id)
        .eq("is_active", true);

      const { data: staffAppointments } = await supabase
        .from("appointments")
        .select("staff_id")
        .eq("tenant_id", tenant.id)
        .eq("appointment_date", today);

      const staffWithAppointments = new Set(
        (staffAppointments || []).map((row: any) => row.staff_id),
      );

      const idleStaff = (staffList || []).filter((s: any) =>
        s.staff_id && !staffWithAppointments.has(s.staff_id)
      );

      if (idleStaff.length > 0) {
        const itemsLabel = idleStaff.slice(0, 5)
          .map((s: any) => s.name)
          .join("، ");
        await sendAlert(
          supabase,
          tenant.id,
          recipients,
          "idle_staff",
          { count: idleStaff.length, items: itemsLabel },
          "/staff",
        );
      }
    }

    return json({ ok: true });
  } catch (error) {
    Logger.error("[SmartAlerts] unexpected error", { error });
    return json({ ok: false, error: "internal_error" }, 500);
  }
};

if (import.meta.main) {
  serve(handler)
}

export default handler
