import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { corsHeaders } from "../_shared/cors.ts";

const MAX_FILE_SIZE_BYTES = 8 * 1024 * 1024;
const SUPPORTED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
]);
const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash-lite";
const REQUIRE_AUTH =
  (Deno.env.get("PRODUCT_AI_EDGE_REQUIRE_AUTH") ?? "true").toLowerCase() !==
  "false";

type AuthenticatedUser = {
  id: string;
};

type ProductExtraction = {
  product_name: string;
  display_name: string;
  brand: string;
  description: string;
  type: string;
  unit: string;
  barcode: string;
  confidence: number;
  missing_fields: string[];
  dynamic_fields: Array<{ key: string; value: string }>;
};

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function getNow() {
  return Date.now();
}

function elapsedMs(startedAt: number) {
  return Math.max(0, Date.now() - startedAt);
}

function getBearerToken(req: Request) {
  const authHeader = req.headers.get("authorization")?.trim() || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return "";
  return authHeader.slice(7).trim();
}

function getGeminiApiKey() {
  return (
    Deno.env.get("PRODUCT_AI_GEMINI_API_KEY") ||
    Deno.env.get("INVOICE_AI_GEMINI_API_KEY") ||
    Deno.env.get("HR_DOCUMENTS_GEMINI_API_KEY") ||
    Deno.env.get("GEMINI_API_KEY") ||
    Deno.env.get("GOOGLE_API_KEY") ||
    ""
  ).trim();
}

function getGeminiModel() {
  return (
    Deno.env.get("PRODUCT_AI_GEMINI_MODEL") ||
    Deno.env.get("GEMINI_MODEL") ||
    DEFAULT_GEMINI_MODEL
  ).trim();
}

function getLocale(formData: FormData) {
  return String(formData.get("locale") || "ar") === "en" ? "en" : "ar";
}

async function assertAuthenticated(
  req: Request,
): Promise<AuthenticatedUser | null> {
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

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function normalizeTextValue(value: unknown) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

function normalizeBarcode(value: unknown) {
  const text = normalizeTextValue(value);
  if (!text) return "";
  return text.replace(/[^\dA-Za-z\-]/g, "");
}

function stripBrandPrefix(productName: string, brand: string) {
  const normalizedProductName = normalizeTextValue(productName);
  const normalizedBrand = normalizeTextValue(brand);
  if (!normalizedProductName || !normalizedBrand) {
    return normalizedProductName;
  }

  const lowerProductName = normalizedProductName.toLowerCase();
  const lowerBrand = normalizedBrand.toLowerCase();
  if (lowerProductName.startsWith(`${lowerBrand} `)) {
    return normalizedProductName.slice(normalizedBrand.length).trim();
  }

  const brandTokens = lowerBrand.split(/\s+/).filter(Boolean);
  const productTokens = normalizedProductName.split(/\s+/).filter(Boolean);
  let startIndex = 0;

  while (
    startIndex < productTokens.length &&
    brandTokens.includes(productTokens[startIndex].toLowerCase())
  ) {
    startIndex++;
  }

  if (startIndex > 0 && startIndex < productTokens.length) {
    return productTokens.slice(startIndex).join(" ").trim();
  }

  return normalizedProductName;
}

function normalizeType(value: unknown) {
  const text = normalizeTextValue(value).toLowerCase();
  if (!text) return "";

  if (
    text.includes("tool") ||
    text.includes("device") ||
    text.includes("equipment") ||
    text.includes("أداة") ||
    text.includes("جهاز")
  ) {
    return "tool";
  }

  if (
    text.includes("consumable") ||
    text.includes("product") ||
    text.includes("supply") ||
    text.includes("مستهلك") ||
    text.includes("منتج")
  ) {
    return "consumable";
  }

  return "";
}

function normalizeUnit(value: unknown) {
  const text = normalizeTextValue(value).toLowerCase();
  if (!text) return "";

  if (["piece", "pcs", "pc"].includes(text) || text.includes("قطعة")) {
    return "piece";
  }
  if (text === "bottle" || text.includes("زجاج")) {
    return "bottle";
  }
  if (text === "box" || text.includes("علبة")) {
    return "box";
  }
  if (text === "kg" || text.includes("كيلو") || text.includes("kilogram")) {
    return "kg";
  }
  if (text === "liter" || text === "l" || text.includes("لتر")) {
    return "liter";
  }
  if (text === "ml" || text.includes("milliliter") || text.includes("مل")) {
    return "ml";
  }
  if (text === "gram" || text === "g" || text.includes("جرام")) {
    return "gram";
  }

  return "";
}

function normalizeDynamicFields(fields: Array<{ key?: unknown; value?: unknown }>) {
  return fields
    .map((field) => ({
      key: normalizeTextValue(field.key),
      value: normalizeTextValue(field.value),
    }))
    .filter((field) => field.key && field.value);
}

function normalizeExtraction(payload: Partial<ProductExtraction>) {
  const brand = normalizeTextValue(payload.brand);
  const canonicalName = stripBrandPrefix(
    normalizeTextValue(payload.product_name),
    brand,
  );

  return {
    product_name: canonicalName,
    display_name: normalizeTextValue(payload.display_name) ||
      [brand, canonicalName].filter(Boolean).join(" ").trim(),
    brand,
    description: normalizeTextValue(payload.description),
    type: normalizeType(payload.type),
    unit: normalizeUnit(payload.unit),
    barcode: normalizeBarcode(payload.barcode),
    confidence:
      typeof payload.confidence === "number" &&
        Number.isFinite(payload.confidence)
        ? Math.min(1, Math.max(0, payload.confidence))
        : 0,
    missing_fields: Array.isArray(payload.missing_fields)
      ? payload.missing_fields
          .map((field) => normalizeTextValue(field))
          .filter(Boolean)
      : [],
    dynamic_fields: Array.isArray(payload.dynamic_fields)
      ? normalizeDynamicFields(payload.dynamic_fields)
      : [],
  };
}

function buildProductSuggestion(extraction: ReturnType<typeof normalizeExtraction>) {
  return {
    name: extraction.product_name || null,
    display_name: extraction.display_name || null,
    brand: extraction.brand || null,
    description: extraction.description || null,
    type: extraction.type || null,
    unit: extraction.unit || null,
    barcode: extraction.barcode || null,
    confidence: extraction.confidence,
  };
}

function buildPrompt(locale: "ar" | "en") {
  if (locale === "en") {
    return `
You are extracting salon inventory product details from a single product photo.
Return JSON only and follow the response schema exactly.

Rules:
- Focus only on fields useful for creating a new inventory item in the mobile app.
- product_name must be the canonical product name without the brand prefix whenever possible.
- display_name should be the full display name as seen on the package.
- brand should contain the manufacturer or brand line only.
- type must be either "tool" or "consumable" when recognizable, otherwise empty string.
- unit must be one of: piece, bottle, box, kg, liter, ml, gram when recognizable, otherwise empty string.
- barcode must contain the readable barcode digits or code if visible, otherwise empty string.
- description must be short and useful, not marketing-heavy.
- If a field is unclear, leave it empty and list it in missing_fields.
`;
  }

  return `
أنت تستخرج بيانات منتج مخزون خاص بالصالون من صورة واحدة للمنتج.
أعد JSON فقط والتزم بالـ schema المحدد.

القواعد:
- ركز فقط على الحقول المفيدة لإنشاء صنف جديد في تطبيق الجوال.
- product_name يجب أن يكون اسم المنتج الأساسي بدون اسم العلامة التجارية كلما أمكن.
- display_name يجب أن يكون الاسم الكامل الظاهر على العبوة.
- brand يجب أن يحتوي على اسم العلامة التجارية أو الشركة فقط.
- type يجب أن يكون "tool" أو "consumable" إذا أمكن التعرف عليه، وإلا اتركه فارغاً.
- unit يجب أن يكون واحداً من: piece, bottle, box, kg, liter, ml, gram إذا أمكن التعرف عليه، وإلا اتركه فارغاً.
- barcode يجب أن يحتوي على الباركود المقروء إذا كان ظاهرًا، وإلا اتركه فارغاً.
- description يجب أن يكون مختصرًا وعمليًا وليس تسويقيًا.
- إذا كان الحقل غير واضح فاتركه فارغًا وأضفه إلى missing_fields.
`;
}

async function callGemini({
  file,
  locale,
}: {
  file: File;
  locale: "ar" | "en";
}) {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error("missing_gemini_api_key");
  }

  const model = getGeminiModel();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const inlineData = {
    mimeType: file.type,
    data: bytesToBase64(bytes),
  };

  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    contents: [
      {
        parts: [
          { text: buildPrompt(locale) },
          { inlineData },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: "application/json",
      responseSchema: {
        type: "object",
        properties: {
          product_name: { type: "string" },
          display_name: { type: "string" },
          brand: { type: "string" },
          description: { type: "string" },
          type: { type: "string" },
          unit: { type: "string" },
          barcode: { type: "string" },
          confidence: { type: "number" },
          missing_fields: {
            type: "array",
            items: { type: "string" },
          },
          dynamic_fields: {
            type: "array",
            items: {
              type: "object",
              properties: {
                key: { type: "string" },
                value: { type: "string" },
              },
              required: ["key", "value"],
            },
          },
        },
        required: [
          "product_name",
          "display_name",
          "brand",
          "description",
          "type",
          "unit",
          "barcode",
          "confidence",
          "missing_fields",
          "dynamic_fields",
        ],
      },
    },
  };

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`gemini_http_${response.status}:${text}`);
  }

  const payload = await response.json();
  const candidate = payload?.candidates?.[0];
  const text = candidate?.content?.parts
    ?.map((part: { text?: string }) => part?.text ?? "")
    .join("")
    .trim();

  if (!text) {
    throw new Error("gemini_empty_response");
  }

  let parsed: ProductExtraction;
  try {
    parsed = JSON.parse(text) as ProductExtraction;
  } catch {
    throw new Error("gemini_invalid_json");
  }

  return {
    model,
    parsed,
    usage: payload?.usageMetadata ?? null,
  };
}

const handler = async (req: Request): Promise<Response> => {
  const totalStartedAt = getNow();
  const timings = {
    auth_ms: 0,
    parse_ms: 0,
    ai_ms: 0,
    total_ms: 0,
  };

  try {
    if (req.method !== "POST") {
      return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
    }

    const authStartedAt = getNow();
    const user = await assertAuthenticated(req);
    timings.auth_ms = elapsedMs(authStartedAt);
    if (!user) {
      timings.total_ms = elapsedMs(totalStartedAt);
      return jsonResponse({ ok: false, error: "unauthorized", timings }, 401);
    }

    const parseStartedAt = getNow();
    const formData = await req.formData();
    const file = formData.get("file");
    const locale = getLocale(formData);
    timings.parse_ms = elapsedMs(parseStartedAt);

    if (!(file instanceof File)) {
      timings.total_ms = elapsedMs(totalStartedAt);
      return jsonResponse({ ok: false, error: "missing_file", timings }, 400);
    }
    if (!SUPPORTED_MIME_TYPES.has(file.type)) {
      timings.total_ms = elapsedMs(totalStartedAt);
      return jsonResponse(
        { ok: false, error: "unsupported_file_type", timings },
        400,
      );
    }
    if (file.size > MAX_FILE_SIZE_BYTES) {
      timings.total_ms = elapsedMs(totalStartedAt);
      return jsonResponse({ ok: false, error: "file_too_large", timings }, 413);
    }

    const aiStartedAt = getNow();
    const gemini = await callGemini({ file, locale });
    timings.ai_ms = elapsedMs(aiStartedAt);
    timings.total_ms = elapsedMs(totalStartedAt);

    const extraction = normalizeExtraction(gemini.parsed);
    const productSuggestion = buildProductSuggestion(extraction);

    return jsonResponse({
      ok: true,
      provider_used: "gemini",
      model_used: gemini.model,
      extraction,
      product_suggestion: productSuggestion,
      usage: gemini.usage,
      timings,
      file: {
        name: file.name,
        size: file.size,
        type: file.type,
      },
    });
  } catch (error) {
    timings.total_ms = elapsedMs(totalStartedAt);
    console.error("product_ai_error", error);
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
