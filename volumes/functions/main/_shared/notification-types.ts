export enum NotificationEventType {
  APPOINTMENT_CREATED = "APPOINTMENT_CREATED",
  APPOINTMENT_UPDATED = "APPOINTMENT_UPDATED",
  APPOINTMENT_CONFIRMED = "APPOINTMENT_CONFIRMED",
  APPOINTMENT_CANCELLED = "APPOINTMENT_CANCELLED",
  APPOINTMENT_RESCHEDULED = "APPOINTMENT_RESCHEDULED",
  APPOINTMENT_TIME_CHANGED = "APPOINTMENT_TIME_CHANGED",
  APPOINTMENT_SERVICES_CHANGED = "APPOINTMENT_SERVICES_CHANGED",
  APPOINTMENT_STAFF_CHANGED = "APPOINTMENT_STAFF_CHANGED",
  APPOINTMENT_REMINDER = "APPOINTMENT_REMINDER",
  APPOINTMENT_STARTED = "APPOINTMENT_STARTED",
  APPOINTMENT_COMPLETED = "APPOINTMENT_COMPLETED",
  APPOINTMENT_NO_SHOW = "APPOINTMENT_NO_SHOW",
}

export enum NotificationRecipientRole {
  ADMIN = "ADMIN",
  STAFF = "STAFF",
  CUSTOMER = "CUSTOMER",
}

export interface NotificationContent {
  title: string;
  message: string;
}

export interface NotificationTemplateParams {
  clientName: string;
  staffName: string;
  serviceName?: string;
  dateTime?: string;
  oldDateTime?: string; // For rescheduling
  oldStaffName?: string;
  oldServiceName?: string;
  branchName?: string;
}
