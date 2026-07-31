import { createClient } from "jsr:@supabase/supabase-js@2";
import { authorizeWebhook } from "../_shared/webhook_auth.ts";

type WebhookPayload = {
  type?: "INSERT" | "UPDATE" | "DELETE";
  table?: string;
  schema?: string;
  record?: {
    id?: string;
    owner_id?: string | null;
  };
};

type DefaultTemplate = {
  event_type: string;
  recipient_type: "customer" | "staff";
  channel: "whatsapp";
  language: "ar";
  body: string;
};

type DefaultService = {
  name: string;
  description: string;
  price: number;
  duration: number;
  is_popular?: boolean;
};

type DefaultCategory = {
  name_ar: string;
  name_en: string;
  icon_path?: string;
  classification?: string;
  services: DefaultService[];
};

function json(resBody: unknown, status = 200) {
  return new Response(JSON.stringify(resBody), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function buildDefaultTemplates(): DefaultTemplate[] {
  return [
    {
      event_type: "pending",
      recipient_type: "customer",
      channel: "whatsapp",
      language: "ar",
      body:
        "مرحبًا {{client_name}} 🌸\nتم استلام طلب حجزك بنجاح، وموعدك حاليًا بانتظار التأكيد من الصالون.\nسيتم إشعارك فور تأكيد الموعد.",
    },
    {
      event_type: "pending",
      recipient_type: "staff",
      channel: "whatsapp",
      language: "ar",
      body:
        "تم إنشاء موعد جديد للعميلة {{client_name}}، والحالة الحالية: بانتظار التأكيد.",
    },
    {
      event_type: "confirmed",
      recipient_type: "customer",
      channel: "whatsapp",
      language: "ar",
      body:
        "مرحبًا {{client_name}} 🌸\nتم تأكيد موعدك بنجاح مع {{staff_name}}.\n📅 التاريخ: {{appointment_date}}\n⏰ الوقت: {{appointment_time}}\nننتظرك في {{branch_name}}.",
    },
    {
      event_type: "confirmed",
      recipient_type: "staff",
      channel: "whatsapp",
      language: "ar",
      body:
        "تم تأكيد موعد العميلة {{client_name}}.\n📅 {{appointment_date}}\n⏰ {{appointment_time}}.",
    },
    {
      event_type: "in_progress",
      recipient_type: "customer",
      channel: "whatsapp",
      language: "ar",
      body:
        "مرحبًا {{client_name}} 🌸\nموعدك جارٍ الآن.\nنتمنى لك تجربة مميزة، وفي حال احتجتِ أي مساعدة لا تترددي بإبلاغنا.",
    },
    {
      event_type: "in_progress",
      recipient_type: "staff",
      channel: "whatsapp",
      language: "ar",
      body: "موعد العميلة {{client_name}} قيد التنفيذ حاليًا.",
    },
    {
      event_type: "completed",
      recipient_type: "customer",
      channel: "whatsapp",
      language: "ar",
      body:
        "مرحبًا {{client_name}} 🌸\nسعدنا بزيارتك لـ {{branch_name}}.\nنأمل أن تكوني قد استمتعتِ بخدمة {{service_name}}.\nنتطلع لرؤيتك مرة أخرى قريبًا 💜",
    },
    {
      event_type: "completed",
      recipient_type: "staff",
      channel: "whatsapp",
      language: "ar",
      body: "تم إنهاء موعد العميلة {{client_name}} بنجاح.",
    },
    {
      event_type: "cancelled",
      recipient_type: "customer",
      channel: "whatsapp",
      language: "ar",
      body:
        "مرحبًا {{client_name}} 🌸\nنود إعلامك بأنه تم إلغاء موعدك.\nفي حال رغبتِ بإعادة الحجز، يسعدنا خدمتك في أي وقت.",
    },
    {
      event_type: "cancelled",
      recipient_type: "staff",
      channel: "whatsapp",
      language: "ar",
      body: "تم إلغاء موعد العميلة {{client_name}}.",
    },
    {
      event_type: "no_show",
      recipient_type: "customer",
      channel: "whatsapp",
      language: "ar",
      body:
        "مرحبًا {{client_name}} 🌸\nلم نتمكن من خدمتك اليوم لعدم حضورك الموعد.\nيسعدنا دائمًا إعادة الحجز في الوقت الذي يناسبك.",
    },
    {
      event_type: "no_show",
      recipient_type: "staff",
      channel: "whatsapp",
      language: "ar",
      body: "لم تحضر العميلة {{client_name}} إلى موعدها المحدد.",
    },
    {
      event_type: "rescheduled",
      recipient_type: "customer",
      channel: "whatsapp",
      language: "ar",
      body:
        "🗓️ تم تحديث موعدك.\nالتوقيت الجديد: {{appointment_date}} {{appointment_time}}\nشكراً لتفهمك.",
    },
    {
      event_type: "rescheduled",
      recipient_type: "staff",
      channel: "whatsapp",
      language: "ar",
      body:
        "🗓️ تم تغيير وقت الموعد.\nالعميل: {{client_name}}\nالجديد: {{appointment_date}} {{appointment_time}}",
    },
    {
      event_type: "reminder",
      recipient_type: "customer",
      channel: "whatsapp",
      language: "ar",
      body:
        "تذكير بموعدك غداً ⏰\nالتاريخ: {{appointment_date}}\nالساعة: {{appointment_time}}\nفي {{branch_name}}.\nبانتظارك!",
    },
    {
      event_type: "reminder",
      recipient_type: "staff",
      channel: "whatsapp",
      language: "ar",
      body:
        "⏰ تذكير: لديك موعد قريب مع {{client_name}} في {{appointment_time}}.",
    },
    {
      event_type: "updated",
      recipient_type: "customer",
      channel: "whatsapp",
      language: "ar",
      body: "تم تحديث تفاصيل حجزك. يرجى مراجعة التفاصيل.",
    },
    {
      event_type: "updated",
      recipient_type: "staff",
      channel: "whatsapp",
      language: "ar",
      body: "📝 تم تحديث تفاصيل موعد {{client_name}}.",
    },
    {
      event_type: "changed_time",
      recipient_type: "customer",
      channel: "whatsapp",
      language: "ar",
      body:
        "🕒 تم تعديل وقت موعدك.\nالتاريخ: {{appointment_date}}\nالساعة: {{appointment_time}}\nبدلاً من {{old_appointment_date}} {{old_appointment_time}}.\nننتظرك في {{branch_name}}.",
    },
    {
      event_type: "changed_time",
      recipient_type: "staff",
      channel: "whatsapp",
      language: "ar",
      body:
        "🕒 تم تعديل وقت الموعد.\nالعميل: {{client_name}}\nالجديد: {{appointment_date}} {{appointment_time}}\nالسابق: {{old_appointment_date}} {{old_appointment_time}}",
    },
    {
      event_type: "changed_services",
      recipient_type: "customer",
      channel: "whatsapp",
      language: "ar",
      body:
        "🧾 تم تعديل خدمات موعدك إلى: {{service_name}}\nبدلاً من {{old_service_name}}.",
    },
    {
      event_type: "changed_services",
      recipient_type: "staff",
      channel: "whatsapp",
      language: "ar",
      body:
        "🧾 تم تعديل خدمات موعد {{client_name}}.\nالخدمات الجديدة: {{service_name}}\nالسابق: {{old_service_name}}",
    },
    {
      event_type: "changed_staff",
      recipient_type: "customer",
      channel: "whatsapp",
      language: "ar",
      body:
        "👩‍💼 تم تغيير الموظف المسؤول عن موعدك إلى {{staff_name}}.\nبدلاً من {{old_staff_name}}.",
    },
    {
      event_type: "changed_staff",
      recipient_type: "staff",
      channel: "whatsapp",
      language: "ar",
      body:
        "👩‍💼 تم تحويل موعد {{client_name}} إليك.\nبدلاً من {{old_staff_name}}.",
    },
  ];
}

function buildDefaultServiceCatalog(): DefaultCategory[] {
  return [
    {
      name_ar: "الشعر",
      name_en: "Hair",
      icon_path: "assets/icons/categories/hair.svg",
      classification: "hair",
      services: [
        {
          name: "قص شعر نسائي",
          description: "قص احترافي مع استشارة شكل الوجه.",
          price: 80,
          duration: 45,
          is_popular: true,
        },
        {
          name: "قص غُرّة",
          description: "قص وتنسيق الغُرّة.",
          price: 30,
          duration: 20,
        },
        {
          name: "سشوار",
          description: "تجفيف وتصفيف بسيط.",
          price: 70,
          duration: 30,
          is_popular: true,
        },
        {
          name: "تسريحة مناسبة",
          description: "تسريحة مناسبة للفعاليات.",
          price: 180,
          duration: 60,
        },
        {
          name: "صبغة جذور",
          description: "تغطية جذور الشعر.",
          price: 200,
          duration: 90,
        },
        {
          name: "صبغة كاملة",
          description: "صبغ كامل للشعر.",
          price: 300,
          duration: 120,
          is_popular: true,
        },
        {
          name: "هايلايت / أومبريه",
          description: "تفتيح خصلات أو تدرج لوني.",
          price: 600,
          duration: 180,
        },
        {
          name: "بروتين / كيراتين",
          description: "علاج فرد وتقوية للشعر.",
          price: 800,
          duration: 180,
        },
        {
          name: "حمام زيت",
          description: "تغذية وترطيب للشعر.",
          price: 120,
          duration: 45,
        },
        {
          name: "علاج ترميم الشعر",
          description: "علاج للتلف والتقصف.",
          price: 200,
          duration: 60,
        },
      ],
    },
    {
      name_ar: "الأظافر",
      name_en: "Nails",
      icon_path: "assets/icons/categories/nails.svg",
      classification: "nails",
      services: [
        {
          name: "مانيكير",
          description: "تنظيف وتجميل الأظافر.",
          price: 70,
          duration: 40,
          is_popular: true,
        },
        {
          name: "باديكير",
          description: "عناية كاملة بالقدمين.",
          price: 90,
          duration: 50,
          is_popular: true,
        },
        {
          name: "إزالة جلد ميت",
          description: "إزالة الجلد الزائد حول الأظافر.",
          price: 40,
          duration: 20,
        },
        {
          name: "طلاء عادي",
          description: "طلاء أظافر كلاسيكي.",
          price: 30,
          duration: 20,
        },
        {
          name: "جل بوليش",
          description: "طلاء جل طويل الأمد.",
          price: 120,
          duration: 45,
        },
        {
          name: "تركيب أكريليك",
          description: "تركيب أظافر أكريليك.",
          price: 250,
          duration: 90,
        },
        {
          name: "إزالة جل / أكريليك",
          description: "إزالة آمنة للجل أو الأكريليك.",
          price: 50,
          duration: 30,
        },
      ],
    },
    {
      name_ar: "العناية بالبشرة",
      name_en: "Skin Care",
      icon_path: "assets/icons/categories/skin.svg",
      classification: "skin",
      services: [
        {
          name: "تنظيف بشرة عميق",
          description: "تنظيف عميق مع بخار وتقشير.",
          price: 250,
          duration: 90,
          is_popular: true,
        },
        {
          name: "تنظيف سريع",
          description: "تنظيف خفيف ومنعش.",
          price: 150,
          duration: 45,
        },
        {
          name: "تقشير كيميائي خفيف",
          description: "تقشير لطيف لإشراق البشرة.",
          price: 200,
          duration: 45,
        },
        {
          name: "ماسك ترطيب",
          description: "ماسك مرطب ومغذي للبشرة.",
          price: 120,
          duration: 30,
        },
        {
          name: "هيدرافيشل",
          description: "تنظيف وترطيب متقدم للبشرة.",
          price: 350,
          duration: 60,
          is_popular: true,
        },
        {
          name: "علاج حب الشباب",
          description: "جلسة مخصصة للبشرة الدهنية.",
          price: 220,
          duration: 60,
        },
      ],
    },
    {
      name_ar: "الحواجب والرموش",
      name_en: "Brows & Lashes",
      icon_path: "assets/icons/categories/brows.svg",
      classification: "brows_lashes",
      services: [
        {
          name: "تحديد حواجب بالخيط",
          description: "تنظيف وتحديد دقيق للحواجب.",
          price: 40,
          duration: 20,
          is_popular: true,
        },
        {
          name: "تنظيف حواجب بالشمع",
          description: "تنظيف سريع بالشمع.",
          price: 45,
          duration: 20,
        },
        {
          name: "صبغة حواجب",
          description: "إضفاء لون طبيعي للحواجب.",
          price: 60,
          duration: 20,
        },
        {
          name: "حنة حواجب",
          description: "تلوين الحواجب بالحنة.",
          price: 80,
          duration: 30,
        },
        {
          name: "رفع رموش",
          description: "رفع وتكثيف الرموش.",
          price: 200,
          duration: 60,
        },
        {
          name: "تركيب رموش كلاسيك",
          description: "تركيب رموش طبيعية كلاسيك.",
          price: 280,
          duration: 90,
        },
        {
          name: "تركيب رموش فوليوم",
          description: "تركيب رموش كثيفة (فوليوم).",
          price: 350,
          duration: 120,
        },
        {
          name: "إزالة رموش",
          description: "إزالة آمنة للرموش المركبة.",
          price: 60,
          duration: 20,
        },
      ],
    },
    {
      name_ar: "المكياج",
      name_en: "Makeup",
      icon_path: "assets/icons/categories/makeup.svg",
      classification: "makeup",
      services: [
        {
          name: "مكياج يومي",
          description: "مكياج ناعم للاستخدام اليومي.",
          price: 250,
          duration: 60,
        },
        {
          name: "مكياج سهرة",
          description: "مكياج كامل للمناسبات.",
          price: 450,
          duration: 90,
          is_popular: true,
        },
        {
          name: "مكياج عروس",
          description: "إطلالة متكاملة للعروس.",
          price: 900,
          duration: 120,
          is_popular: true,
        },
        {
          name: "تثبيت مكياج",
          description: "تثبيت سريع للمكياج.",
          price: 80,
          duration: 15,
        },
      ],
    },
    {
      name_ar: "إزالة الشعر",
      name_en: "Hair Removal",
      icon_path: "assets/icons/categories/waxing.svg",
      classification: "hair_removal",
      services: [
        {
          name: "شمع كامل الجسم",
          description: "إزالة شعر كامل الجسم بالشمع.",
          price: 300,
          duration: 90,
          is_popular: true,
        },
        {
          name: "شمع نصف الجسم",
          description: "إزالة شعر نصف الجسم بالشمع.",
          price: 180,
          duration: 45,
        },
        {
          name: "شمع منطقة واحدة",
          description: "إزالة شعر منطقة محددة.",
          price: 60,
          duration: 20,
        },
        {
          name: "سويت للمناطق الحساسة",
          description: "إزالة شعر بالسويت للمناطق الحساسة.",
          price: 120,
          duration: 30,
        },
      ],
    },
    {
      name_ar: "الليزر",
      name_en: "Laser",
      icon_path: "assets/icons/categories/laser.svg",
      classification: "laser",
      services: [
        {
          name: "ليزر إبطين",
          description: "جلسة ليزر للإبطين.",
          price: 120,
          duration: 20,
        },
        {
          name: "ليزر بكيني",
          description: "جلسة ليزر لمنطقة البكيني.",
          price: 180,
          duration: 30,
        },
        {
          name: "ليزر وجه كامل",
          description: "جلسة ليزر للوجه بالكامل.",
          price: 150,
          duration: 25,
        },
        {
          name: "ليزر يدين ورجلين",
          description: "جلسة لليدين والرجلين.",
          price: 250,
          duration: 45,
        },
        {
          name: "ليزر جسم كامل",
          description: "جلسة ليزر لكامل الجسم.",
          price: 600,
          duration: 90,
          is_popular: true,
        },
      ],
    },
    {
      name_ar: "العناية بالجسم",
      name_en: "Body Care",
      icon_path: "assets/icons/categories/body.svg",
      classification: "body",
      services: [
        {
          name: "سكرب جسم",
          description: "تقشير وترطيب للجسم.",
          price: 180,
          duration: 45,
        },
        {
          name: "حمام مغربي",
          description: "جلسة حمام مغربي كاملة.",
          price: 320,
          duration: 90,
          is_popular: true,
        },
        {
          name: "ترطيب جسم عميق",
          description: "ترطيب مكثف للجسم.",
          price: 200,
          duration: 45,
        },
        {
          name: "تفتيح مناطق",
          description: "تفتيح المناطق الحساسة.",
          price: 150,
          duration: 30,
        },
      ],
    },
    {
      name_ar: "المساج والسبا",
      name_en: "Spa & Massage",
      icon_path: "assets/icons/categories/spa.svg",
      classification: "spa",
      services: [
        {
          name: "مساج استرخاء 60 دقيقة",
          description: "مساج للاسترخاء الكامل.",
          price: 250,
          duration: 60,
          is_popular: true,
        },
        {
          name: "مساج عميق 60 دقيقة",
          description: "مساج علاجي للعضلات.",
          price: 300,
          duration: 60,
        },
        {
          name: "مساج ظهر ورقبة",
          description: "جلسة مركزة للظهر والرقبة.",
          price: 180,
          duration: 30,
        },
        {
          name: "مساج حجارة ساخنة",
          description: "مساج بالحجارة الساخنة.",
          price: 350,
          duration: 75,
        },
        {
          name: "بخار / ساونا",
          description: "جلسة بخار أو ساونا.",
          price: 120,
          duration: 30,
        },
      ],
    },
    {
      name_ar: "العرائس",
      name_en: "Bridal",
      icon_path: "assets/icons/categories/bridal.svg",
      classification: "bridal",
      services: [
        {
          name: "باقة عروس أساسية",
          description: "مكياج + تسريحة + عناية بسيطة.",
          price: 1800,
          duration: 240,
          is_popular: true,
        },
        {
          name: "باقة عروس شاملة",
          description: "مكياج + تسريحة + عناية كاملة + أظافر.",
          price: 2600,
          duration: 300,
        },
        {
          name: "تجربة مكياج عروس",
          description: "جلسة تجربة قبل الزفاف.",
          price: 400,
          duration: 90,
        },
        {
          name: "تسريحة عروس",
          description: "تسريحة خاصة للعروس.",
          price: 600,
          duration: 120,
        },
      ],
    },
    {
      name_ar: "الأطفال",
      name_en: "Kids",
      icon_path: "assets/icons/categories/kids.svg",
      classification: "kids",
      services: [
        {
          name: "قص شعر أطفال",
          description: "قص شعر مناسب للأطفال.",
          price: 50,
          duration: 30,
        },
        {
          name: "تسريحة أطفال بسيطة",
          description: "تسريحة خفيفة للأطفال.",
          price: 80,
          duration: 30,
        },
      ],
    },
    {
      name_ar: "الرجالي",
      name_en: "Men",
      icon_path: "assets/icons/categories/men.svg",
      classification: "men",
      services: [
        {
          name: "قص شعر رجالي",
          description: "قص وتنسيق للشعر.",
          price: 60,
          duration: 30,
        },
        {
          name: "تهذيب لحية",
          description: "تهذيب وتنسيق اللحية.",
          price: 40,
          duration: 20,
        },
        {
          name: "ماسك رجالي",
          description: "عناية بالوجه للرجال.",
          price: 90,
          duration: 30,
        },
      ],
    },
    {
      name_ar: "استشارات",
      name_en: "Consultation",
      icon_path: "assets/icons/categories/consultation.svg",
      classification: "consultation",
      services: [
        {
          name: "استشارة لون الشعر",
          description: "تقييم واختيار اللون المناسب.",
          price: 50,
          duration: 20,
        },
        {
          name: "استشارة بشرة",
          description: "تقييم حالة البشرة.",
          price: 50,
          duration: 20,
        },
      ],
    },
  ];
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const handler = async (req: Request) => {
  const isAuth = await authorizeWebhook(req, "SEED_BRANCH_SETTINGS_SECRET");
  if (!isAuth) return json({ error: "Unauthorized" }, 401);

  let payload: WebhookPayload;
  try {
    payload = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  if (payload.table !== "tenants" || payload.type !== "INSERT") {
    return json({ ignored: "not_tenants_insert" });
  }

  const tenantId = payload.record?.id;
  if (!tenantId) return json({ error: "Missing tenant id" }, 400);

  const ownerId = payload.record?.owner_id ?? null;

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });

  let branchId: string | null = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    const { data: branch, error: branchError } = await supabase
      .from("branches")
      .select("id")
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();

    if (branchError) {
      return json({ error: branchError.message }, 500);
    }

    if (branch?.id) {
      branchId = branch.id;
      break;
    }

    await sleep(500);
  }

  if (!branchId) {
    return json({ error: "branch_not_ready" }, 409);
  }

  const seedResults: Record<string, unknown> = {
    templates: { seeded: 0, skipped: false },
    categories: { seeded: 0, skipped: false },
    services: { seeded: 0, skipped: false },
  };

  const { count: templateCount, error: templateCountError } = await supabase
    .from("message_templates")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId)
    .is("branch_id", null);

  if (templateCountError) return json({ error: templateCountError.message }, 500);

  if (!templateCount || templateCount === 0) {
    const templates = buildDefaultTemplates().map((template) => ({
      ...template,
      tenant_id: tenantId,
      branch_id: null,
      created_by: ownerId,
      updated_by: ownerId,
      is_enabled: true,
    }));

    const { error } = await supabase.from("message_templates").insert(templates);
    if (error) return json({ error: error.message }, 500);
    seedResults.templates = { seeded: templates.length, skipped: false };
  } else {
    seedResults.templates = { seeded: 0, skipped: true, count: templateCount };
  }

  const defaultCatalog = buildDefaultServiceCatalog();
  const categoryNames = defaultCatalog.map((cat) => cat.name_en);

  const { data: existingCategories, error: existingCategoriesError } =
    await supabase
      .from("service_categories")
      .select("id, name_en")
      .eq("tenant_id", tenantId)
      .eq("branch_id", branchId)
      .in("name_en", categoryNames);

  if (existingCategoriesError) {
    return json({ error: existingCategoriesError.message }, 500);
  }

  const categoryIdByName = new Map<string, string>();
  for (const cat of existingCategories ?? []) {
    if (cat?.name_en && cat?.id) categoryIdByName.set(cat.name_en, cat.id);
  }

  const categoriesToInsert = defaultCatalog
    .filter((cat) => !categoryIdByName.has(cat.name_en))
    .map((cat) => ({
      name_ar: cat.name_ar,
      name_en: cat.name_en,
      icon_path: cat.icon_path ?? "assets/icons/categories/other.svg",
      classification: "service",
      parent_id: null,
      level: 0,
      is_active: true,
      tenant_id: tenantId,
      branch_id: branchId,
    }));

  if (categoriesToInsert.length > 0) {
    const { data: insertedCategories, error: insertCategoriesError } =
      await supabase
        .from("service_categories")
        .insert(categoriesToInsert)
        .select("id, name_en");
    if (insertCategoriesError) {
      return json({ error: insertCategoriesError.message }, 500);
    }
    for (const cat of insertedCategories ?? []) {
      if (cat?.name_en && cat?.id) categoryIdByName.set(cat.name_en, cat.id);
    }
    seedResults.categories = {
      seeded: categoriesToInsert.length,
      skipped: false,
    };
  } else {
    seedResults.categories = {
      seeded: 0,
      skipped: true,
      count: existingCategories?.length ?? 0,
    };
  }

  const { data: existingServices, error: existingServicesError } =
    await supabase
      .from("services")
      .select("name")
      .eq("tenant_id", tenantId)
      .eq("branch_id", branchId);

  if (existingServicesError) {
    return json({ error: existingServicesError.message }, 500);
  }

  const existingServiceNames = new Set(
    (existingServices ?? [])
      .map((row) => row?.name)
      .filter((name): name is string => Boolean(name)),
  );

  const servicesToInsert = defaultCatalog.flatMap((category) => {
    const categoryId = categoryIdByName.get(category.name_en);
    if (!categoryId) return [];
    return category.services
      .filter((service) => !existingServiceNames.has(service.name))
      .map((service) => ({
        category_id: categoryId,
        branch_id: branchId,
        name: service.name,
        description: service.description,
        price: service.price,
        duration: service.duration,
        is_active: true,
        is_popular: Boolean(service.is_popular),
        tenant_id: tenantId,
      }));
  });

  if (servicesToInsert.length > 0) {
    const { error: insertServicesError } = await supabase
      .from("services")
      .insert(servicesToInsert);
    if (insertServicesError) {
      return json({ error: insertServicesError.message }, 500);
    }
  }

  seedResults.services = {
    seeded: servicesToInsert.length,
    skipped: servicesToInsert.length === 0,
  };

  return json({ ok: true, seeded: seedResults });
};

if (import.meta.main) {
  Deno.serve(handler)
}

export default handler
