import { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { Logger } from "./logger.ts";

export type InAppNotificationPayload = {
  userId: string;
  title: string;
  message: string;
  type?: string;
  entityType?: string;
  entityId?: string;
  tenantId?: string;
  branchId?: string;
  metadata?: Record<string, any>;
};

/**
 * Creates an in-app notification in the 'notifications' table.
 */
export async function createInAppNotification(
  supabase: SupabaseClient,
  payload: InAppNotificationPayload,
) {
  Logger.info("[Notifications] create", {
    userId: payload.userId,
    type: payload.type || "system",
    entityType: payload.entityType,
    entityId: payload.entityId,
    event: payload.metadata?.event,
    role: payload.metadata?.role,
  });

  const { error } = await supabase.from("notifications").insert({
    user_id: payload.userId,
    title: payload.title,
    message: payload.message,
    type: payload.type || "system",
    entity_type: payload.entityType,
    entity_id: payload.entityId,
    tenant_id: payload.tenantId,
    branch_id: payload.branchId,
    metadata: payload.metadata,
    is_read: false,
  });

  if (error) {
    Logger.error("[Notifications] create failed", { error });
    return { ok: false, error };
  }

  return { ok: true };
}
