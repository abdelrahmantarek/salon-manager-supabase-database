import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders } from "../_shared/cors.ts";

const DEFAULT_IMAGE_MODEL = "gemini-3.1-flash-image";
const REQUIRE_AUTH =
  (Deno.env.get("SERVICE_IMAGE_AI_EDGE_REQUIRE_AUTH") ?? "true")
    .toLowerCase() !== "false";

type AuthenticatedUser = {
  id: string;
  app_metadata?: Record<string, unknown>;
  user_metadata?: Record<string, unknown>;
};

type ServiceImageRequest = {
  service_name?: unknown;
  service_description?: unknown;
  category_name?: unknown;
  locale?: unknown;
};

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function elapsedMs(startedAt: number) {
  return Math.max(0, Date.now() - startedAt);
}

function getBearerToken(req: Request) {
  const authHeader = req.headers.get("authorization")?.trim() || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return "";
  return authHeader.slice(7).trim();
}

function getGoogleApiKey() {
  return (
    Deno.env.get("SERVICE_IMAGE_AI_GEMINI_API_KEY") ||
    Deno.env.get("PRODUCT_AI_GEMINI_API_KEY") ||
    Deno.env.get("INVOICE_AI_GEMINI_API_KEY") ||
    Deno.env.get("HR_DOCUMENTS_GEMINI_API_KEY") ||
    Deno.env.get("GEMINI_API_KEY") ||
    Deno.env.get("GOOGLE_API_KEY") ||
    ""
  ).trim();
}

function getImageModel() {
  return (
    Deno.env.get("SERVICE_IMAGE_AI_GEMINI_MODEL") ||
    Deno.env.get("GEMINI_IMAGE_MODEL") ||
    Deno.env.get("PRODUCT_AI_GEMINI_MODEL") ||
    Deno.env.get("INVOICE_AI_GEMINI_MODEL") ||
    Deno.env.get("HR_DOCUMENTS_GEMINI_MODEL") ||
    DEFAULT_IMAGE_MODEL
  ).trim();
}

function getTenantId(user: AuthenticatedUser): string {
  const appTenantId = user.app_metadata?.tenant_id;
  if (typeof appTenantId === "string" && appTenantId.trim()) {
    return appTenantId.trim();
  }

  const userTenantId = user.user_metadata?.tenant_id;
  if (typeof userTenantId === "string" && userTenantId.trim()) {
    return userTenantId.trim();
  }

  return "";
}

function getServiceClient() {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("missing_supabase_service_role");
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

async function assertAuthenticated(req: Request): Promise<AuthenticatedUser | null> {
  if (!REQUIRE_AUTH) return { id: "public" };

  const token = getBearerToken(req);
  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!token || !supabaseUrl || !supabaseAnonKey) return null;

  const response = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/auth/v1/user`, {
    headers: {
      apikey: supabaseAnonKey,
      authorization: `Bearer ${token}`,
    },
  });
  if (!response.ok) return null;

  const user = (await response.json().catch(() => null)) as AuthenticatedUser | null;
  if (!user?.id) return null;
  return user;
}

async function canWriteServices(user: AuthenticatedUser): Promise<boolean> {
  if (!REQUIRE_AUTH) return true;

  const tenantId = getTenantId(user);
  if (!tenantId) return false;

  const supabase = getServiceClient();

  const { data: ownerTenant, error: ownerError } = await supabase
    .from("tenants")
    .select("id")
    .eq("id", tenantId)
    .eq("owner_id", user.id)
    .maybeSingle();

  if (ownerError) {
    console.error("service_image_ai_owner_permission_check_failed", ownerError);
  }
  if (ownerTenant) return true;

  const { data, error } = await supabase
    .from("permissions")
    .select("services_write")
    .eq("user_id", user.id)
    .eq("tenant_id", tenantId)
    .maybeSingle<{ services_write: boolean | null }>();

  if (error) {
    console.error("service_image_ai_permission_check_failed", error);
    return false;
  }

  return data?.services_write === true;
}

function textValue(value: unknown) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

function getLocale(value: unknown): "ar" | "en" {
  return textValue(value) === "en" ? "en" : "ar";
}

function buildPrompt({
  serviceName,
  serviceDescription,
  categoryName,
  locale,
}: {
  serviceName: string;
  serviceDescription: string;
  categoryName: string;
  locale: "ar" | "en";
}) {
  const serviceLine = locale === "ar"
    ? `الخدمة: ${serviceName}`
    : `Service: ${serviceName}`;
  const categoryLine = categoryName
    ? locale === "ar"
      ? `التصنيف: ${categoryName}`
      : `Category: ${categoryName}`
    : "";
  const descriptionLine = serviceDescription
    ? locale === "ar"
      ? `الوصف: ${serviceDescription}`
      : `Description: ${serviceDescription}`
    : "";

  if (locale === "en") {
    return `
Create a polished square promotional image for a beauty salon service.
${serviceLine}
${categoryLine}
${descriptionLine}

Visual direction:
- Clean luxury salon aesthetic, modern and professional.
- Show the service concept clearly without text, logos, watermarks, UI, or price labels.
- Use soft studio lighting, elegant neutral background, and realistic spa/salon materials.
- The image should work as a compact service thumbnail in a mobile app.
- Avoid medical, invasive, explicit, or before/after imagery.
`;
  }

  return `
أنشئ صورة مربعة أنيقة لخدمة داخل صالون تجميل.
${serviceLine}
${categoryLine}
${descriptionLine}

التوجيه البصري:
- أسلوب صالون فاخر ونظيف وحديث.
- اجعل فكرة الخدمة واضحة بدون أي نصوص أو شعارات أو علامات مائية أو أسعار داخل الصورة.
- استخدم إضاءة ناعمة وخلفية راقية ومحايدة ومواد واقعية مناسبة للصالون.
- يجب أن تصلح الصورة كصورة مصغرة للخدمة داخل تطبيق جوال.
- تجنب الصور الطبية أو الجراحية أو الصريحة أو صور قبل/بعد.
`;
}

function extractOutputImage(payload: Record<string, unknown>) {
  const textParts: string[] = [];

  const candidates = payload["candidates"];
  if (Array.isArray(candidates)) {
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== "object") continue;
      const content = (candidate as Record<string, unknown>)["content"];
      if (!content || typeof content !== "object") continue;
      const parts = (content as Record<string, unknown>)["parts"];
      if (!Array.isArray(parts)) continue;

      for (const part of parts) {
        if (!part || typeof part !== "object") continue;
        const partRecord = part as Record<string, unknown>;
        const text = textValue(partRecord["text"]);
        if (text) textParts.push(text);

        const inlineData = partRecord["inlineData"] ?? partRecord["inline_data"];
        if (!inlineData || typeof inlineData !== "object") continue;
        const image = inlineData as Record<string, unknown>;
        const data = textValue(image["data"]);
        const mimeType = textValue(image["mimeType"] ?? image["mime_type"]) ||
          "image/png";
        if (data) return { data, mimeType };
      }
    }
  }

  if (textParts.length > 0) {
    throw new Error(
      `google_image_text_only_response:${textParts.join(" ").slice(0, 240)}`,
    );
  }

  const directImage =
    payload["output_image"] ??
    payload["outputImage"] ??
    payload["image"];

  if (directImage && typeof directImage === "object") {
    const image = directImage as Record<string, unknown>;
    const data = textValue(image["data"]);
    const mimeType = textValue(image["mime_type"] ?? image["mimeType"]) ||
      "image/png";
    if (data) return { data, mimeType };
  }

  const steps = payload["steps"];
  if (Array.isArray(steps)) {
    for (let stepIndex = steps.length - 1; stepIndex >= 0; stepIndex--) {
      const step = steps[stepIndex];
      if (!step || typeof step !== "object") continue;
      const stepRecord = step as Record<string, unknown>;
      const outputImage =
        stepRecord["output_image"] ??
        stepRecord["outputImage"] ??
        stepRecord["image"];
      if (outputImage && typeof outputImage === "object") {
        const image = outputImage as Record<string, unknown>;
        const data = textValue(image["data"]);
        const mimeType = textValue(image["mime_type"] ?? image["mimeType"]) ||
          "image/png";
        if (data) return { data, mimeType };
      }
    }
  }

  throw new Error("google_image_empty_response");
}

async function callGoogleImage({
  prompt,
}: {
  prompt: string;
}) {
  const apiKey = getGoogleApiKey();
  if (!apiKey) {
    throw new Error("missing_google_api_key");
  }

  const model = getImageModel();
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [{ text: prompt }],
          },
        ],
        generationConfig: {
          responseModalities: ["TEXT", "IMAGE"],
        },
      }),
    },
  );

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`google_image_http_${response.status}:${text}`);
  }

  const payload = (await response.json()) as Record<string, unknown>;
  const image = extractOutputImage(payload);

  return {
    model,
    image,
    interaction_id: textValue(payload["id"]) || null,
    usage: payload["usage"] ?? null,
  };
}

const handler = async (req: Request): Promise<Response> => {
  const totalStartedAt = Date.now();
  const timings = {
    auth_ms: 0,
    permission_ms: 0,
    ai_ms: 0,
    total_ms: 0,
  };

  try {
    if (req.method !== "POST") {
      return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
    }

    const authStartedAt = Date.now();
    const user = await assertAuthenticated(req);
    timings.auth_ms = elapsedMs(authStartedAt);
    if (!user) {
      timings.total_ms = elapsedMs(totalStartedAt);
      return jsonResponse({ ok: false, error: "unauthorized", timings }, 401);
    }

    const permissionStartedAt = Date.now();
    const hasPermission = await canWriteServices(user);
    timings.permission_ms = elapsedMs(permissionStartedAt);
    if (!hasPermission) {
      timings.total_ms = elapsedMs(totalStartedAt);
      return jsonResponse({ ok: false, error: "forbidden", timings }, 403);
    }

    const body = (await req.json().catch(() => ({}))) as ServiceImageRequest;
    const serviceName = textValue(body.service_name);
    const serviceDescription = textValue(body.service_description);
    const categoryName = textValue(body.category_name);
    const locale = getLocale(body.locale);

    if (!serviceName) {
      timings.total_ms = elapsedMs(totalStartedAt);
      return jsonResponse(
        { ok: false, error: "missing_service_name", timings },
        400,
      );
    }

    const prompt = buildPrompt({
      serviceName,
      serviceDescription,
      categoryName,
      locale,
    });

    const aiStartedAt = Date.now();
    const generated = await callGoogleImage({ prompt });
    timings.ai_ms = elapsedMs(aiStartedAt);
    timings.total_ms = elapsedMs(totalStartedAt);

    return jsonResponse({
      ok: true,
      provider_used: "google_gemini",
      model_used: generated.model,
      image: {
        data: generated.image.data,
        mime_type: generated.image.mimeType,
      },
      interaction_id: generated.interaction_id,
      usage: generated.usage,
      timings,
    });
  } catch (error) {
    timings.total_ms = elapsedMs(totalStartedAt);
    console.error("service_image_ai_error", error);
    return jsonResponse(
      {
        ok: false,
        error: error instanceof Error ? error.message : "internal_error",
        timings,
      },
      500,
    );
  }
};

if (import.meta.main) {
  serve(handler);
}

export default handler;
