// supabase/functions/appointments-listener/index.ts
import { createClient } from "jsr:@supabase/supabase-js@2";
import { WhatsAppSender } from "../_shared/whatsapp.ts";
import { authorizeWebhook } from "../_shared/webhook_auth.ts";
import { createInAppNotification } from "../_shared/notifications.ts";
import {
  NotificationEventType,
  NotificationRecipientRole,
  NotificationTemplateParams,
} from "../_shared/notification-types.ts";
import { getNotificationTemplate } from "../_shared/notification-templates.ts";
import { sendAppointmentFcm } from "../_shared/appointment_fcm.ts";
import type { EnrichedAppointment } from "../_shared/appointment_service.ts";
import {
  ClientService,
  StaffService,
  AdminService,
} from "../_shared/role_services.ts";
import {
  ClientFcmAppTemplate,
  ClientWhatsAppTemplate,
  StaffFcmAppTemplate,
  StaffWhatsAppTemplate,
  type TemplateVars,
} from "../_shared/appointment-notification-templates.ts";
import {
  formatAppointmentDate,
  formatAppointmentTime,
} from "../_shared/formatting.ts";
import { Logger } from "../_shared/logger.ts";

type WebhookPayload = {
  type: "INSERT" | "UPDATE" | "DELETE";
  table: string;
  schema: string;
  record?: any;
  old_record?: any;
};

function json(resBody: unknown, status = 200) {
  return new Response(JSON.stringify(resBody), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function writeDispatchLog(
  supabase: ReturnType<typeof createClient>,
  data: {
    eventKey: string;
    entityId: string;
    op: string;
    lastAction?: string | null;
    tenantId: string;
    status: string;
    error?: string | null;
    payload?: Record<string, unknown>;
  },
) {
  const { error } = await supabase.from("notification_dispatch_log").insert({
    event_key: `${data.eventKey}:${data.entityId}:${data.op}:${crypto.randomUUID()}`,
    entity_type: "appointment",
    entity_id: data.entityId,
    op: data.op,
    last_action: data.lastAction ?? null,
    tenant_id: data.tenantId,
    payload: data.payload ?? {},
    status: data.status,
    error: data.error ?? null,
  });

  if (error) {
    Logger.error("[DispatchLog] insert failed", { error: error.message });
  }
}

function pickRecord(p: WebhookPayload) {
  if (p.type === "DELETE") return p.old_record;
  return p.record;
}

function readNotifyFlag(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "false" || normalized === "0") return false;
    if (normalized === "true" || normalized === "1") return true;
  }
  return true;
}

function detectEventType(
  p: WebhookPayload,
  rec: any,
  old: any,
): NotificationEventType {
  const type = p.type;
  const status = (rec?.status || "").toLowerCase();
  const oldStatus = (old?.status || "").toLowerCase();
  const lastAction = (rec?.last_action || "").toLowerCase();

  // A. INSERT -> CREATED
  if (type === "INSERT") {
    return NotificationEventType.APPOINTMENT_CREATED;
  }

  // B. UPDATE -> Status Changes
  if (type === "UPDATE") {
    if (!old) return NotificationEventType.APPOINTMENT_UPDATED;

    const isStartedStatus = status === "processing" || status === "in_progress";
    const wasStartedStatus =
      oldStatus === "processing" || oldStatus === "in_progress";

    if (status === "cancelled" && oldStatus !== "cancelled")
      return NotificationEventType.APPOINTMENT_CANCELLED;
    if (status === "confirmed" && oldStatus !== "confirmed")
      return NotificationEventType.APPOINTMENT_CONFIRMED;
    if (status === "completed" && oldStatus !== "completed")
      return NotificationEventType.APPOINTMENT_COMPLETED;
    if (status === "no_show" && oldStatus !== "no_show")
      return NotificationEventType.APPOINTMENT_NO_SHOW;
    if (isStartedStatus && !wasStartedStatus && lastAction === "status_change")
      return NotificationEventType.APPOINTMENT_STARTED;

    // Check for time change
    if (
      rec.start_time !== old.start_time ||
      rec.appointment_date !== old.appointment_date ||
      rec.end_time !== old.end_time
    ) {
      return NotificationEventType.APPOINTMENT_TIME_CHANGED;
    }

    // Check for staff change
    if (rec.staff_id !== old.staff_id) {
      return NotificationEventType.APPOINTMENT_STAFF_CHANGED;
    }

    // Heuristic for services change
    if (
      rec.total_price !== old.total_price ||
      rec.total_duration !== old.total_duration ||
      rec.final_price !== old.final_price
    ) {
      return NotificationEventType.APPOINTMENT_SERVICES_CHANGED;
    }
  }

  // Default fallback
  return NotificationEventType.APPOINTMENT_UPDATED;
}

function getChangedFields(rec: any, old: any): string[] {
  if (!rec || !old) return [];
  const fields = [
    "status",
    "appointment_date",
    "start_time",
    "end_time",
    "staff_id",
    "branch_id",
    "client_id",
    "total_price",
    "final_price",
    "total_duration",
    "discount",
    "price_adjustment",
    "notify_staff",
    "notify_client",
    "services",
    "last_action",
  ];

  return fields.filter((field) => rec[field] !== old[field]);
}

function isNotificationSettingsOnlyUpdate(rec: any, old: any): boolean {
  const changedFields = getChangedFields(rec, old);
  if (changedFields.length === 0) return false;

  const allowed = new Set([
    "notify_staff",
    "notify_client",
    "updated_at",
    "updated_by",
  ]);

  return changedFields.every((field) => allowed.has(field));
}

function isPaymentProcessedUpdate(rec: any, old: any): boolean {
  if (!rec || !old) return false;
  if (rec.last_action !== "payment_processed") return false;
  if (old.last_action === "payment_processed") return false;

  const fieldsToCheck = [
    "status",
    "appointment_date",
    "start_time",
    "end_time",
    "staff_id",
    "branch_id",
    "client_id",
    "total_price",
    "final_price",
    "total_duration",
    "discount",
    "price_adjustment",
  ];

  return fieldsToCheck.every((field) => rec[field] === old[field]);
}

function buildTemplateParams(
  fullAppointment: EnrichedAppointment,
  clientName: string,
  staffName: string,
  oldRecord?: any,
): NotificationTemplateParams {
  const branchName = fullAppointment.branch_name || "الصالون";
  const oldStaffName = oldRecord?.staff_name ?? undefined;
  const oldServiceName = getServiceLabelFromRecord(oldRecord) || undefined;
  const formattedDate = formatAppointmentDate(fullAppointment.appointment_date);
  const formattedTime = formatAppointmentTime(
    fullAppointment.appointment_date,
    fullAppointment.start_time,
  );
  const oldDateTime = oldRecord?.appointment_date && oldRecord?.start_time
    ? `${formatAppointmentDate(oldRecord.appointment_date)} ${
      formatAppointmentTime(oldRecord.appointment_date, oldRecord.start_time)
    }`
    : undefined;

  return {
    clientName,
    staffName,
    serviceName: getServiceLabelFromRecord(fullAppointment) || undefined,
    dateTime: `${formattedDate} ${formattedTime}`,
    oldDateTime,
    oldStaffName,
    oldServiceName,
    branchName,
  };
}

function buildTemplateVars(
  fullAppointment: EnrichedAppointment,
  clientName: string,
  staffName: string,
  oldRecord?: any,
): TemplateVars {
  const formattedDate = formatAppointmentDate(fullAppointment.appointment_date);
  const formattedTime = formatAppointmentTime(
    fullAppointment.appointment_date,
    fullAppointment.start_time,
  );
  const oldDate = oldRecord?.appointment_date
    ? formatAppointmentDate(oldRecord.appointment_date)
    : "";
  const oldTime =
    oldRecord?.start_time && oldRecord?.appointment_date
      ? formatAppointmentTime(oldRecord.appointment_date, oldRecord.start_time)
      : "";
  const serviceNames = (fullAppointment.services ?? [])
    .map((service) => service.service_name)
    .filter((name) => Boolean(name));
  const serviceLabel =
    serviceNames.length > 0 ? serviceNames.join("، ") : "الخدمة";
  const branchName = fullAppointment.branch_name || "الصالون";
  const oldServiceLabel = getServiceLabelFromRecord(oldRecord) || "";

  return {
    client_name: clientName,
    staff_name: staffName,
    appointment_date: formattedDate,
    appointment_time: formattedTime,
    old_appointment_date: oldDate,
    old_appointment_time: oldTime,
    old_staff_name: oldRecord?.staff_name || "",
    old_service_name: oldServiceLabel,
    branch_name: branchName,
    branch_address: fullAppointment.branch_address || "",
    branch_city: fullAppointment.branch_city || "",
    branch_phone_number: fullAppointment.branch_phone_number || "",
    branch_google_maps_url: fullAppointment.branch_google_maps_url || "",
    service_name: serviceLabel,
    link: "https://yoursalon.com/appointments/" + fullAppointment.id,
  };
}

function getServiceLabelFromRecord(record?: any): string {
  const rawServices = record?.services;
  if (!rawServices) return "";

  let parsed: unknown = rawServices;
  if (typeof rawServices === "string") {
    try {
      parsed = JSON.parse(rawServices);
    } catch {
      return "";
    }
  }

  if (!Array.isArray(parsed)) return "";

  const names = parsed
    .map((service) =>
      typeof service?.service_name === "string" ? service.service_name : "",
    )
    .filter((name) => Boolean(name));

  return names.length > 0 ? names.join("، ") : "";
}

const handler = async (req: Request) => {
  console.log("[Listener] Received Request"); // DEBUG

  // 1) Auth & Setup
  const isAuth = await authorizeWebhook(req, "APPOINTMENTS_WEBHOOK_SECRET");
  if (!isAuth) {
    console.error("[Listener] Unauthorized");
    return json({ error: "Unauthorized" }, 401);
  }

  let payload: WebhookPayload;
  try {
    payload = await req.json();
    console.log(
      `[Listener] Payload Type: ${payload.type}, Table: ${payload.table}`,
    ); // DEBUG
  } catch (e) {
    console.error("[Listener] Invalid JSON", e);
    return json({ error: "Invalid JSON" }, 400);
  }

  if (payload.table !== "appointments") return json({ ignored: "wrong_table" });

  const record = pickRecord(payload);
  if (!record?.id) {
    console.log("[Listener] No Record ID");
    return json({ ignored: "no_record_id" });
  }
  if (
    payload.type === "UPDATE" &&
    isPaymentProcessedUpdate(record, payload.old_record)
  ) {
    return json({ ignored: "payment_processed_update" });
  }
  if (
    payload.type === "UPDATE" &&
    isNotificationSettingsOnlyUpdate(record, payload.old_record)
  ) {
    return json({ ignored: "notification_settings_update" });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });

  // Fetch full appointment with enriched data
  console.log("[Listener] Fetching enriched appointment data...");
  const { AppointmentService } =
    await import("../_shared/appointment_service.ts");
  const fullAppointment = await AppointmentService.getEnrichedAppointment(
    supabase,
    record.id,
  );

  if (!fullAppointment) {
    console.error("[Listener] Failed to fetch appointment");
    return json({ error: "Failed to fetch appointment data" }, 500);
  }

  console.log("[Listener] Appointment enriched successfully");

  const { data: notifyRow, error: notifyError } = await supabase
    .from("appointments")
    .select("notify_staff, notify_client")
    .eq("id", record.id)
    .single();

  if (notifyError) {
    Logger.warn("[Listener] Failed to fetch notify flags", {
      appointmentId: record.id,
      error: notifyError.message,
    });
  }

  const resolvedNotifyStaff = readNotifyFlag(
    notifyRow?.notify_staff ?? record?.notify_staff,
  );
  const resolvedNotifyClient = readNotifyFlag(
    notifyRow?.notify_client ?? record?.notify_client,
  );

  // 2) Detect Event
  const eventType = detectEventType(payload, record, payload.old_record);
  console.log(
    `[Listener] Detected Event: ${eventType} for appointment ${record.id}`,
  );
  if (payload.type === "UPDATE") {
    Logger.info("[Listener] Update diagnostics", {
      appointmentId: record.id,
      eventType,
      status: record?.status,
      oldStatus: payload.old_record?.status,
      lastAction: record?.last_action,
      changedFields: getChangedFields(record, payload.old_record),
      notifyStaff: resolvedNotifyStaff,
      notifyClient: resolvedNotifyClient,
    });
  }

  // 3) Gather Context Data using Shared Services
  console.log("[Listener] Gathering Context...");
  console.log(
    "[Listener] Full Appointment Data:",
    JSON.stringify(
      {
        id: fullAppointment.id,
        staff_id: fullAppointment.staff_id,
        client_id: fullAppointment.client_id,
        staff: fullAppointment.staff,
        client: fullAppointment.client,
      },
      null,
      2,
    ),
  );

  const {
    userId: staffUserId,
    name: staffName,
    phone: staffPhone,
  } = await StaffService.getStaffFromAppointment(supabase, fullAppointment);

  const { name: clientName, phone: clientPhone } =
    ClientService.getClientFromAppointment(fullAppointment);

  const adminUserIds = await AdminService.getAdminsFromAppointment(
    supabase,
    fullAppointment,
  );

  console.log(
    `[Listener] EXTRACTED NAMES - Client: "${clientName}", Staff: "${staffName}" (${staffUserId}), Admins: ${adminUserIds.length}`,
  );

  const templateParams = buildTemplateParams(
    fullAppointment,
    clientName,
    staffName,
    payload.old_record,
  );
  const templateVars = buildTemplateVars(
    fullAppointment,
    clientName,
    staffName,
    payload.old_record,
  );

  console.log(
    "[Listener] Template Variables:",
    JSON.stringify(templateVars, null, 2),
  );

  // 4) Orchestrate Dispatch
  const dispatchLog: any = {
    in_app: 0,
    fcm_staff: 0,
    fcm_client: 0,
    whatsapp_staff: 0,
    whatsapp_client: 0,
  };
  const waSender = new WhatsAppSender();

  // Initialize Template Service (dynamic import to avoid circular dependency issues)
  const { TemplateService } = await import("../_shared/template_service.ts");
  const templateService = new TemplateService(supabase);
  const staffWhatsAppTemplate = new StaffWhatsAppTemplate(templateService);
  const clientWhatsAppTemplate = new ClientWhatsAppTemplate(templateService);
  const staffFcmTemplate = new StaffFcmAppTemplate();
  const clientFcmTemplate = new ClientFcmAppTemplate();

  const shouldNotifyClient =
    resolvedNotifyClient &&
    eventType !== NotificationEventType.APPOINTMENT_NO_SHOW &&
    eventType !== NotificationEventType.APPOINTMENT_UPDATED;

  // --- A) Notify ADMINS (In-App) ---
  const adminContent = getNotificationTemplate(
    eventType,
    NotificationRecipientRole.ADMIN,
    templateParams,
  );
  for (const adminId of adminUserIds) {
    if (
      adminId === staffUserId &&
      eventType !== NotificationEventType.APPOINTMENT_CREATED
    )
      continue;

    // console.log(`[Listener] Notifying Admin: ${adminId}`);
    const { error } = await createInAppNotification(supabase, {
      userId: adminId,
      title: adminContent.title,
      message: adminContent.message,
      type: "booking",
      entityType: "appointment",
      entityId: fullAppointment.id,
      tenantId: fullAppointment.tenant_id,
      branchId: fullAppointment.branch_id,
      metadata: { event: eventType, role: "ADMIN" },
    });
    if (!error) dispatchLog.in_app++;
  }

  // --- B) Notify STAFF ---
  let staffContent = { title: "", message: "" };

  if (!resolvedNotifyStaff) {
    Logger.info("[Listener] Staff WhatsApp skipped: notify_staff disabled", {
      appointmentId: fullAppointment.id,
    });
    await writeDispatchLog(supabase, {
      eventKey: `${eventType}:staff_whatsapp`,
      entityId: fullAppointment.id,
      op: payload.type,
      lastAction: record?.last_action,
      tenantId: fullAppointment.tenant_id,
      status: "skipped",
      error: "notify_staff_disabled",
    });
  } else {
    staffContent = staffFcmTemplate.build(eventType, templateParams);

    if (staffUserId) {
      const { error } = await createInAppNotification(supabase, {
        userId: staffUserId,
        title: staffContent.title,
        message: staffContent.message,
        type: "booking",
        entityType: "appointment",
        entityId: fullAppointment.id,
        tenantId: fullAppointment.tenant_id,
        branchId: fullAppointment.branch_id,
        metadata: { event: eventType, role: "STAFF" },
      });
      if (!error) dispatchLog.in_app++;
    } else {
      Logger.warn("[Listener] Staff in-app skipped: missing staff user", {
        appointmentId: fullAppointment.id,
        staffId: fullAppointment.staff_id,
      });
      await writeDispatchLog(supabase, {
        eventKey: `${eventType}:staff_inapp`,
        entityId: fullAppointment.id,
        op: payload.type,
        lastAction: record?.last_action,
        tenantId: fullAppointment.tenant_id,
        status: "skipped",
        error: "missing_staff_user",
        payload: { staffId: fullAppointment.staff_id },
      });
    }

    if (eventType === NotificationEventType.APPOINTMENT_UPDATED) {
      Logger.info("[Listener] Staff WhatsApp skipped: appointment updated", {
        appointmentId: fullAppointment.id,
      });
      await writeDispatchLog(supabase, {
        eventKey: `${eventType}:staff_whatsapp`,
        entityId: fullAppointment.id,
        op: payload.type,
        lastAction: record?.last_action,
        tenantId: fullAppointment.tenant_id,
        status: "skipped",
        error: "appointment_updated",
      });
    } else if (!staffPhone) {
      Logger.warn("[Listener] Staff WhatsApp skipped: missing staff_phone", {
        appointmentId: fullAppointment.id,
        staffUserId,
      });
      await writeDispatchLog(supabase, {
        eventKey: `${eventType}:staff_whatsapp`,
        entityId: fullAppointment.id,
        op: payload.type,
        lastAction: record?.last_action,
        tenantId: fullAppointment.tenant_id,
        status: "skipped",
        error: "missing_staff_phone",
        payload: { staffUserId },
      });
    } else if (!waSender.isConfigured()) {
      Logger.warn("[Listener] Staff WhatsApp skipped: not configured", {
        appointmentId: fullAppointment.id,
      });
      await writeDispatchLog(supabase, {
        eventKey: `${eventType}:staff_whatsapp`,
        entityId: fullAppointment.id,
        op: payload.type,
        lastAction: record?.last_action,
        tenantId: fullAppointment.tenant_id,
        status: "skipped",
        error: "whatsapp_not_configured",
      });
    } else {
      const waBody = await staffWhatsAppTemplate.build(
        {
          eventType,
          templateParams,
          templateVars,
          branchId: fullAppointment.branch_id,
        },
        staffContent.message,
      );

      if (waBody) {
        Logger.info("[Listener] Sending WhatsApp to Staff", {
          appointmentId: fullAppointment.id,
          staffPhone,
        });
        const waRes = await waSender.sendMessage(staffPhone, waBody);
        if (waRes.ok) {
          dispatchLog.whatsapp_staff++;
          await writeDispatchLog(supabase, {
            eventKey: `${eventType}:staff_whatsapp`,
            entityId: fullAppointment.id,
            op: payload.type,
            lastAction: record?.last_action,
            tenantId: fullAppointment.tenant_id,
            status: "sent",
            payload: { staffPhone },
          });
        } else {
          console.error("[Listener] WA Staff Failed:", waRes.error);
          await writeDispatchLog(supabase, {
            eventKey: `${eventType}:staff_whatsapp`,
            entityId: fullAppointment.id,
            op: payload.type,
            lastAction: record?.last_action,
            tenantId: fullAppointment.tenant_id,
            status: "failed",
            error: String(waRes.error ?? "whatsapp_send_failed"),
            payload: { staffPhone },
          });
        }
      } else {
        Logger.warn("[Listener] Staff WhatsApp skipped: empty template", {
          appointmentId: fullAppointment.id,
          eventType,
        });
        await writeDispatchLog(supabase, {
          eventKey: `${eventType}:staff_whatsapp`,
          entityId: fullAppointment.id,
          op: payload.type,
          lastAction: record?.last_action,
          tenantId: fullAppointment.tenant_id,
          status: "skipped",
          error: "empty_template",
        });
      }
    }
  }

  // --- C) Notify CUSTOMER ---
  const customerContent = clientFcmTemplate.build(eventType, templateParams);

  // 1) WhatsApp (Customer) - Dynamic Template
  if (clientPhone && waSender.isConfigured() && shouldNotifyClient) {
    const waBody = await clientWhatsAppTemplate.build(
      {
        eventType,
        templateParams,
        templateVars,
        branchId: fullAppointment.branch_id,
      },
      customerContent.message,
    );

    if (waBody) {
      console.log(`[Listener] Sending WhatsApp to Client (${clientPhone})...`);
      const waRes = await waSender.sendMessage(clientPhone, waBody);
      if (waRes.ok) dispatchLog.whatsapp_client++;
      else console.error("[Listener] WA Client Failed:", waRes.error);
    }
  }

  // --- D) Dispatch FCM (Staff + Client) ---
  const fcmRecord = shouldNotifyClient
    ? record
    : { ...record, client_phone: null };
  const shouldNotifyStaff = resolvedNotifyStaff && Boolean(staffPhone);
  const shouldDispatchAppointmentFcm =
    Boolean(record.branch_id) || shouldNotifyStaff ||
    (clientPhone && shouldNotifyClient);
  if (shouldDispatchAppointmentFcm) {
    // console.log("[Listener] Dispatching FCM...");
    const fcmResults = await sendAppointmentFcm(
      staffContent.title,
      staffContent.message,
      fcmRecord,
      shouldNotifyStaff ? staffPhone : null,
      {
        staff: shouldNotifyStaff
          ? { title: staffContent.title, message: staffContent.message }
          : undefined,
        client: shouldNotifyClient
          ? { title: customerContent.title, message: customerContent.message }
          : undefined,
      },
      payload.type,
    );
    dispatchLog.fcm_staff = fcmResults.staffStatus;
    dispatchLog.fcm_client = fcmResults.clientStatus;
    dispatchLog.fcm_realtime = fcmResults.realtimeStatus;
  }

  return json({ ok: true, event: eventType, dispatched: dispatchLog });
};

if (import.meta.main) {
  Deno.serve(handler)
}

export default handler
