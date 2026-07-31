import {
  NotificationEventType,
  NotificationRecipientRole,
  NotificationTemplateParams,
} from "./notification-types.ts";
import { getNotificationTemplate } from "./notification-templates.ts";
import { TemplateService } from "./template_service.ts";

export type TemplateVars = {
  client_name: string;
  staff_name: string;
  appointment_date: string;
  appointment_time: string;
  old_appointment_date: string;
  old_appointment_time: string;
  old_staff_name: string;
  old_service_name: string;
  branch_name: string;
  branch_address: string;
  branch_city: string;
  branch_phone_number: string;
  branch_google_maps_url: string;
  service_name: string;
  link: string;
};

export type WhatsAppTemplateContext = {
  eventType: NotificationEventType;
  templateParams: NotificationTemplateParams;
  templateVars: TemplateVars;
  branchId: string;
};

export type FcmTemplateResult = {
  title: string;
  message: string;
};

export function getDbEventType(evt: NotificationEventType): string {
  switch (evt) {
    case NotificationEventType.APPOINTMENT_CREATED:
      return "pending";
    case NotificationEventType.APPOINTMENT_CONFIRMED:
      return "confirmed";
    case NotificationEventType.APPOINTMENT_CANCELLED:
      return "cancelled";
    case NotificationEventType.APPOINTMENT_COMPLETED:
      return "completed";
    case NotificationEventType.APPOINTMENT_NO_SHOW:
      return "no_show";
    case NotificationEventType.APPOINTMENT_STARTED:
      return "in_progress";
    case NotificationEventType.APPOINTMENT_RESCHEDULED:
      return "rescheduled";
    case NotificationEventType.APPOINTMENT_TIME_CHANGED:
      return "changed_time";
    case NotificationEventType.APPOINTMENT_SERVICES_CHANGED:
      return "changed_services";
    case NotificationEventType.APPOINTMENT_STAFF_CHANGED:
      return "changed_staff";
    case NotificationEventType.APPOINTMENT_UPDATED:
      return "updated";
    default:
      return evt.toLowerCase();
  }
}

class WhatsAppTemplateBuilder {
  constructor(
    private readonly templateService: TemplateService,
    private readonly recipientType: "staff" | "customer",
  ) {}

  async build(
    ctx: WhatsAppTemplateContext,
    fallbackMessage: string,
  ): Promise<string> {
    const dbEventType = getDbEventType(ctx.eventType);
    const waBody = await this.templateService.getTemplate(
      dbEventType,
      this.recipientType,
      "whatsapp",
      "ar",
      ctx.branchId,
    );

    if (!waBody) return "";

    return this.templateService.render(waBody, ctx.templateVars);
  }
}

export class StaffWhatsAppTemplate {
  private readonly builder: WhatsAppTemplateBuilder;

  constructor(templateService: TemplateService) {
    this.builder = new WhatsAppTemplateBuilder(templateService, "staff");
  }

  build(ctx: WhatsAppTemplateContext, fallbackMessage: string) {
    return this.builder.build(ctx, fallbackMessage);
  }
}

export class ClientWhatsAppTemplate {
  private readonly builder: WhatsAppTemplateBuilder;

  constructor(templateService: TemplateService) {
    this.builder = new WhatsAppTemplateBuilder(templateService, "customer");
  }

  build(ctx: WhatsAppTemplateContext, fallbackMessage: string) {
    return this.builder.build(ctx, fallbackMessage);
  }
}

export class StaffFcmAppTemplate {
  build(
    eventType: NotificationEventType,
    templateParams: NotificationTemplateParams,
  ): FcmTemplateResult {
    return getNotificationTemplate(
      eventType,
      NotificationRecipientRole.STAFF,
      templateParams,
    );
  }
}

export class ClientFcmAppTemplate {
  build(
    eventType: NotificationEventType,
    templateParams: NotificationTemplateParams,
  ): FcmTemplateResult {
    return getNotificationTemplate(
      eventType,
      NotificationRecipientRole.CUSTOMER,
      templateParams,
    );
  }
}
