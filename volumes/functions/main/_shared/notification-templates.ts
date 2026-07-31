import {
  NotificationEventType,
  NotificationRecipientRole,
  NotificationContent,
  NotificationTemplateParams,
} from "./notification-types.ts";

/**
 * Returns the specific title and message for a given event and role.
 */
export function getNotificationTemplate(
  event: NotificationEventType,
  role: NotificationRecipientRole,
  params: NotificationTemplateParams,
): NotificationContent {
  const {
    clientName,
    staffName,
    serviceName,
    dateTime,
    oldDateTime,
    oldStaffName,
    oldServiceName,
    branchName,
  } = params;

  switch (event) {
    // ----------------------------------------------------
    // 1. APPOINTMENT_CREATED
    // ----------------------------------------------------
    case NotificationEventType.APPOINTMENT_CREATED:
      if (role === NotificationRecipientRole.ADMIN) {
        return {
          title: "📌 حجز جديد",
          message: `تم إنشاء حجز جديد للعميل ${clientName} مع ${staffName} في ${dateTime}`,
        };
      } else if (role === NotificationRecipientRole.STAFF) {
        return {
          title: "📅 موعد جديد",
          message: `تم إضافة موعد جديد لجدولك مع ${clientName} في ${dateTime}`,
        };
      } else {
        // CUSTOMER
        return {
          title: "✅ تم استلام طلب الحجز",
          message: `تم تسجيل موعدك مبدئياً مع ${staffName}. سنقوم بتأكيده قريباً.`,
        };
      }

    // ----------------------------------------------------
    // 2. APPOINTMENT_UPDATED
    // ----------------------------------------------------
    case NotificationEventType.APPOINTMENT_UPDATED:
      if (role === NotificationRecipientRole.ADMIN) {
        return {
          title: "✏️ تحديث موعد",
          message: `تم تعديل تفاصيل موعد العميل ${clientName}`,
        };
      } else if (role === NotificationRecipientRole.STAFF) {
        return {
          title: "✏️ تعديل في جدولك",
          message: `طرأ تعديل على موعدك مع ${clientName}`,
        };
      } else {
        return {
          title: "📝 تحديث الموعد",
          message: `تم تعديل تفاصيل موعدك مع ${staffName}. للتفاصيل تواصل معنا.`,
        };
      }

    // ----------------------------------------------------
    // 3. APPOINTMENT_CONFIRMED
    // ----------------------------------------------------
    case NotificationEventType.APPOINTMENT_CONFIRMED:
      if (role === NotificationRecipientRole.ADMIN) {
        return {
          title: "✅ تأكيد موعد",
          message: `تم تثبيت الحجز للعميل ${clientName}`,
        };
      } else if (role === NotificationRecipientRole.STAFF) {
        return {
          title: "👍 تأكيد حضور",
          message: `الموعد مع ${clientName} مؤكد الآن`,
        };
      } else {
        return {
          title: "🎉 تم تأكيد موعدك",
          message: `حجزك مع ${staffName} مؤكد في ${dateTime}. ننتظرك!`,
        };
      }

    // ----------------------------------------------------
    // 4. APPOINTMENT_CANCELLED
    // ----------------------------------------------------
    case NotificationEventType.APPOINTMENT_CANCELLED:
      if (role === NotificationRecipientRole.ADMIN) {
        return {
          title: "❌ إلغاء موعد",
          message: `تم إلغاء موعد العميل ${clientName}`,
        };
      } else if (role === NotificationRecipientRole.STAFF) {
        return {
          title: "🚫 موعد ملغي",
          message: `تم إلغاء موعدك مع ${clientName}. تم تحرير الوقت في جدولك.`,
        };
      } else {
        return {
          title: "❌ تم إلغاء الموعد",
          message: `نأسف، تم إلغاء موعدك المحدد سلفاً. يمكنك الحجز مجدداً في أي وقت.`,
        };
      }

    // ----------------------------------------------------
    // 5. APPOINTMENT_RESCHEDULED
    // ----------------------------------------------------
    case NotificationEventType.APPOINTMENT_RESCHEDULED:
      const timeMsg = oldDateTime ? `(بدلاً من ${oldDateTime})` : "";
      if (role === NotificationRecipientRole.ADMIN) {
        return {
          title: "🗓️ إعادة جدولة",
          message: `تغيير موعد العميل ${clientName} إلى ${dateTime}`,
        };
      } else if (role === NotificationRecipientRole.STAFF) {
        return {
          title: "🗓️ تغيير وقت",
          message: `انتقل موعد ${clientName} إلى ${dateTime} ${timeMsg}`,
        };
      } else {
        return {
          title: "🗓️ موعد جديد",
          message: `تم تغيير موعدك ليصبح في ${dateTime}. نرجو أن يناسبك الوقت الجديد.`,
        };
      }

    // ----------------------------------------------------
    // 6. APPOINTMENT_TIME_CHANGED
    // ----------------------------------------------------
    case NotificationEventType.APPOINTMENT_TIME_CHANGED:
      if (role === NotificationRecipientRole.ADMIN) {
        return {
          title: "🕒 تغيير وقت الموعد",
          message: `تم تعديل وقت موعد العميل ${clientName} إلى ${dateTime}`,
        };
      } else if (role === NotificationRecipientRole.STAFF) {
        return {
          title: "🕒 تغيير وقت",
          message: `تم تعديل موعد ${clientName} إلى ${dateTime}`,
        };
      } else {
        const oldMsg = oldDateTime ? `بدلاً من ${oldDateTime}. ` : "";
        return {
          title: "🕒 تم تغيير وقت الموعد",
          message: `تم تعديل موعدك ليصبح ${dateTime}. ${oldMsg}ننتظرك في ${branchName}.`,
        };
      }

    // ----------------------------------------------------
    // 7. APPOINTMENT_SERVICES_CHANGED
    // ----------------------------------------------------
    case NotificationEventType.APPOINTMENT_SERVICES_CHANGED:
      if (role === NotificationRecipientRole.ADMIN) {
        return {
          title: "🧾 تغيير خدمات الموعد",
          message: `تم تعديل خدمات موعد العميل ${clientName}`,
        };
      } else if (role === NotificationRecipientRole.STAFF) {
        return {
          title: "🧾 تحديث الخدمات",
          message: `تم تعديل خدمات موعدك مع ${clientName}`,
        };
      } else {
        const oldServiceMsg = oldServiceName
          ? `بدلاً من ${oldServiceName}. `
          : "";
        return {
          title: "🧾 تم تحديث الخدمات",
          message: `تم تعديل خدمات موعدك إلى ${serviceName}. ${oldServiceMsg}للاستفسار تواصل معنا.`,
        };
      }

    // ----------------------------------------------------
    // 8. APPOINTMENT_STAFF_CHANGED
    // ----------------------------------------------------
    case NotificationEventType.APPOINTMENT_STAFF_CHANGED:
      if (role === NotificationRecipientRole.ADMIN) {
        return {
          title: "👩‍💼 تغيير الموظف",
          message: `تم تغيير الموظف للعميل ${clientName} إلى ${staffName}`,
        };
      } else if (role === NotificationRecipientRole.STAFF) {
        return {
          title: "👩‍💼 تغيير الموظف",
          message: `تم إعادة تعيين موعد ${clientName} إلى ${staffName}`,
        };
      } else {
        const oldStaffMsg = oldStaffName ? `بدلاً من ${oldStaffName}. ` : "";
        return {
          title: "👩‍💼 تم تغيير الموظف",
          message: `تم تعديل الموظف المسؤول عن موعدك إلى ${staffName}. ${oldStaffMsg}`,
        };
      }

    // ----------------------------------------------------
    // 9. APPOINTMENT_STARTED
    // ----------------------------------------------------
    case NotificationEventType.APPOINTMENT_STARTED:
      if (role === NotificationRecipientRole.ADMIN) {
        return {
          title: "▶️ بدء موعد",
          message: `بدأت الخدمة للعميل ${clientName}`,
        };
      } else if (role === NotificationRecipientRole.STAFF) {
        return {
          title: "🚀 خدمة جارية",
          message: `بدأ الموعد مع ${clientName}`,
        };
      } else {
        return {
          title: "▶️ بدأت خدمتك",
          message: `نتمنى لك تجربة رائعة مع ${staffName}!`,
        };
      }

    // ----------------------------------------------------
    // 10. APPOINTMENT_COMPLETED
    // ----------------------------------------------------
    case NotificationEventType.APPOINTMENT_COMPLETED:
      if (role === NotificationRecipientRole.ADMIN) {
        return {
          title: "🏁 إكمال موعد",
          message: `انتهت خدمة العميل ${clientName} بنجاح`,
        };
      } else if (role === NotificationRecipientRole.STAFF) {
        return {
          title: "✨ مهمة مكتملة",
          message: `أحسنت! انتهى الموعد مع ${clientName}`,
        };
      } else {
        return {
          title: "🌟 شكراً لزيارتك",
          message: `سعدنا بخدمتك اليوم! نتمنى رؤيتك قريباً.`,
        };
      }

    // ----------------------------------------------------
    // 11. APPOINTMENT_NO_SHOW
    // ----------------------------------------------------
    case NotificationEventType.APPOINTMENT_NO_SHOW:
      if (role === NotificationRecipientRole.ADMIN) {
        return {
          title: "👻 عدم حضور (No-Show)",
          message: `العميل ${clientName} لم يحضر للموعد`,
        };
      } else if (role === NotificationRecipientRole.STAFF) {
        return {
          title: "⚠️ عدم حضور",
          message: `لم يحضر ${clientName} في الموعد المحدد`,
        };
      } else {
        return {
          title: "⚠️ لم نتمكن من رؤيتك",
          message: `افتقدناك اليوم! تم تسجيل حالة عدم حضور للموعد.`,
        };
      }

    // ----------------------------------------------------
    // Default / REMINDER fallback
    // ----------------------------------------------------
    default:
      return {
        title: "تنويــه",
        message: `تحديث بخصوص موعدك مع ${clientName}`,
      };
  }
}
