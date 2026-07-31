import { FcmSender } from "./fcm.ts";

export type AppointmentFcmResult = {
  staffStatus: string;
  clientStatus: string;
  realtimeStatus: string;
};

export type FcmMessageContent = {
  title: string;
  message: string;
};

export type FcmOverrides = {
  staff?: FcmMessageContent;
  client?: FcmMessageContent;
};

/**
 * Sends FCM notifications for an appointment update to both Staff and Client.
 * Topics:
 * - Realtime: appointments_realtime_branch_{branchId}
 * - Staff: user_{staffPhone without +}
 * - Client: user_{clientPhone without +}
 */
export async function sendAppointmentFcm(
  defaultTitle: string,
  defaultMessage: string,
  record: any, // Appointment record
  staffPhone: string | null,
  overrides?: FcmOverrides,
  realtimeEventType?: string,
): Promise<AppointmentFcmResult> {
  const fcmSender = new FcmSender();
  const results: AppointmentFcmResult = {
    staffStatus: "skipped",
    clientStatus: "skipped",
    realtimeStatus: "skipped",
  };

  if (!fcmSender.isConfigured()) {
    results.staffStatus = "not_configured";
    results.clientStatus = "not_configured";
    results.realtimeStatus = "not_configured";
    return results;
  }

  const notificationData = {
    type: "appointment",
    entity_type: "appointment",
    entity_id: String(record.id),
    appointment_id: String(record.id),
    event_type: realtimeEventType ?? "UPDATE",
    tenant_id: record.tenant_id ? String(record.tenant_id) : "",
    branch_id: record.branch_id ? String(record.branch_id) : "",
    staff_id: record.staff_id ? String(record.staff_id) : "",
    click_action: "FLUTTER_NOTIFICATION_CLICK",
  };

  const branchId = record.branch_id ? String(record.branch_id) : "";
  if (branchId) {
    const topic =
      `appointments_realtime_branch_${sanitizeTopicSegment(branchId)}`;
    console.log(`[FCM] Sending Appointment Realtime Topic: ${topic}`);
    const res = await fcmSender.sendDataToTopic(topic, notificationData);
    console.log(
      `[FCM] Appointment Realtime Result: ${res.ok ? "OK" : res.error}`,
    );
    results.realtimeStatus = res.ok ? "sent" : `failed: ${res.error}`;
  } else {
    console.log("[FCM] Skipped Appointment Realtime: No branch_id");
    results.realtimeStatus = "no_branch";
  }

  // 1. Send to Staff
  if (staffPhone) {
    const topicPhone = staffPhone.replace(/[^\d]/g, "");
    const topic = `user_${topicPhone}`;
    console.log(`[FCM] Sending to Staff Topic: ${topic}`); // LOG

    const title = overrides?.staff?.title ?? defaultTitle;
    const message = overrides?.staff?.message ?? defaultMessage;

    const res = await fcmSender.sendToTopic(
      topic,
      title,
      message,
      notificationData,
    );
    console.log(`[FCM] Staff Result: ${res.ok ? "OK" : res.error}`); // LOG
    results.staffStatus = res.ok ? "sent" : `failed: ${res.error}`;
  } else {
    console.log("[FCM] Skipped Staff: No phone number"); // LOG
    results.staffStatus = "no_phone";
  }

  // 2. Send to Client
  // client_phone is usually in the appointment record
  const clientPhone = record.client_phone;
  if (clientPhone) {
    const topicPhone = clientPhone.replace(/[^\d]/g, "");
    const topic = `user_${topicPhone}`;
    console.log(`[FCM] Sending to Client Topic: ${topic}`); // LOG

    const title = overrides?.client?.title ?? defaultTitle;
    const message = overrides?.client?.message ?? defaultMessage;

    const res = await fcmSender.sendToTopic(
      topic,
      title,
      message,
      notificationData,
    );
    console.log(`[FCM] Client Result: ${res.ok ? "OK" : res.error}`); // LOG
    results.clientStatus = res.ok ? "sent" : `failed: ${res.error}`;
  } else {
    console.log("[FCM] Skipped Client: No phone number"); // LOG
    results.clientStatus = "no_phone";
  }

  return results;
}

function sanitizeTopicSegment(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9-_.~%]/g, "_");
}
