import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders } from "../_shared/cors.ts";

const MAX_FILE_SIZE_BYTES = 8 * 1024 * 1024;
const SUPPORTED_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
]);
const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash-lite";
const REQUIRE_AUTH =
  (Deno.env.get("INVOICE_AI_EDGE_REQUIRE_AUTH") ?? "true").toLowerCase() !==
  "false";

type AuthenticatedUser = {
  id: string;
  app_metadata?: Record<string, unknown>;
  user_metadata?: Record<string, unknown>;
};

type ExtractionPayload = {
  type: string;
  employee_name: string;
  employee_id: string;
  contract_type: string;
  contract_start_date: string;
  contract_end_date: string;
  base_salary: string;
  commission_rate: string;
  branch_name: string;
  notes: string;
  missing_fields: string[];
  confidence: number;
  dynamic_fields: Array<{ key: string; value: string }>;
  items: Array<{
    name: string;
    quantity: string;
    unit: string;
    unit_price: string;
    line_total: string;
    details: string;
  }>;
};

type ExpenseSuggestion = {
  amount: number | null;
  vendor: string | null;
  description: string | null;
  expense_date: string | null;
  category: string | null;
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
    Deno.env.get("INVOICE_AI_GEMINI_API_KEY") ||
    Deno.env.get("HR_DOCUMENTS_GEMINI_API_KEY") ||
    Deno.env.get("GEMINI_API_KEY") ||
    Deno.env.get("GOOGLE_API_KEY") ||
    ""
  ).trim();
}

function getGeminiModel() {
  return (
    Deno.env.get("INVOICE_AI_GEMINI_MODEL") ||
    Deno.env.get("GEMINI_MODEL") ||
    DEFAULT_GEMINI_MODEL
  ).trim();
}

function getLocale(formData: FormData) {
  return String(formData.get("locale") || "ar") === "en" ? "en" : "ar";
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

async function canWriteDocuments(user: AuthenticatedUser): Promise<boolean> {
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
    console.error("invoice_ai_owner_permission_check_failed", ownerError);
  }
  if (ownerTenant) return true;

  const { data, error } = await supabase
    .from("permissions")
    .select("documents_write")
    .eq("user_id", user.id)
    .eq("tenant_id", tenantId)
    .maybeSingle<{ documents_write: boolean | null }>();

  if (error) {
    console.error("invoice_ai_permission_check_failed", error);
    return false;
  }

  return data?.documents_write === true;
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function stringValue(value: unknown) {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function normalizeKey(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "");
}

function normalizeAmountString(value: string) {
  const digits = value
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/\u066b/g, ".")
    .replace(/\u066c/g, ",")
    .replace(/[^\d,.\-+]/g, "");

  if (!digits) return "";

  const lastComma = digits.lastIndexOf(",");
  const lastDot = digits.lastIndexOf(".");

  if (lastComma !== -1 && lastDot !== -1) {
    const decimalIndex = Math.max(lastComma, lastDot);
    const integerPart = digits.slice(0, decimalIndex).replace(/[,.]/g, "");
    const decimalPart = digits.slice(decimalIndex + 1).replace(/[,.]/g, "");
    return decimalPart ? `${integerPart}.${decimalPart}` : integerPart;
  }

  const separator = lastComma !== -1 ? "," : lastDot !== -1 ? "." : "";
  if (!separator) return digits;

  const parts = digits.split(separator);
  if (parts.length <= 1) return digits;

  const lastPart = parts[parts.length - 1] ?? "";
  const hasRepeatedGrouping = parts.length > 2 && parts.slice(1).every((part) => part.length === 3);
  const hasSingleThousandsGroup =
    parts.length === 2 &&
    parts[0].length >= 1 &&
    parts[0].length <= 3 &&
    lastPart.length === 3;

  if (hasRepeatedGrouping || hasSingleThousandsGroup) {
    return parts.join("");
  }

  if (lastPart.length >= 1 && lastPart.length <= 2) {
    return `${parts.slice(0, -1).join("")}.${lastPart}`;
  }

  return parts.join("");
}

function parseAmount(value: string) {
  if (!value.trim()) return null;
  const normalized = normalizeAmountString(value);
  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseInvoiceDate(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return null;

  const direct = new Date(trimmed);
  if (!Number.isNaN(direct.getTime())) {
    return direct.toISOString().slice(0, 10);
  }

  const matchDMY = trimmed.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
  if (matchDMY) {
    const day = Number(matchDMY[1]);
    const month = Number(matchDMY[2]);
    const year = Number(matchDMY[3].length === 2 ? `20${matchDMY[3]}` : matchDMY[3]);
    const parsed = new Date(year, month - 1, day);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString().slice(0, 10);
    }
  }

  const matchYMD = trimmed.match(/(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/);
  if (matchYMD) {
    const year = Number(matchYMD[1]);
    const month = Number(matchYMD[2]);
    const day = Number(matchYMD[3]);
    const parsed = new Date(year, month - 1, day);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString().slice(0, 10);
    }
  }

  return null;
}

function inferExpenseCategory(text: string) {
  const normalized = text.toLowerCase();
  if (/rent|lease|ايجار|إيجار/u.test(normalized)) return "rent";
  if (/electric|water|gas|utility|bill|كهرب|مياه|غاز|فاتورة/u.test(normalized)) {
    return "utilities";
  }
  if (/salary|wage|payroll|راتب|رواتب|أجر|اجر/u.test(normalized)) {
    return "salaries";
  }
  if (/ad|ads|marketing|campaign|اعلان|إعلان|تسويق/u.test(normalized)) {
    return "marketing";
  }
  if (/tool|equipment|device|machine|معدات|اداة|أداة|جهاز/u.test(normalized)) {
    return "equipment";
  }
  return "products";
}

function getDynamicFieldValue(extraction: ExtractionPayload, keys: string[]) {
  const normalizedKeys = new Set(keys.map(normalizeKey));
  for (let index = extraction.dynamic_fields.length - 1; index >= 0; index -= 1) {
    const field = extraction.dynamic_fields[index];
    const key = normalizeKey(field.key || "");
    if (!key || !normalizedKeys.has(key)) continue;
    const value = stringValue(field.value);
    if (value) return value;
  }
  return "";
}

function extractJson(content: string | null | undefined) {
  if (!content) return null;
  const trimmed = content.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = (fenced ? fenced[1] : trimmed).trim();

  const tryParse = (value: string) => {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  };

  const direct = tryParse(candidate);
  if (direct) return direct;

  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return tryParse(candidate.slice(start, end + 1));
  }

  return null;
}

function normalizeExtraction(raw: unknown): ExtractionPayload {
  const record =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const fields = Array.isArray(record.dynamic_fields)
    ? record.dynamic_fields
    : [];

  const dynamicFields = fields
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const field = item as Record<string, unknown>;
      const key = stringValue(field.key);
      const value = stringValue(field.value);
      return key || value ? { key, value } : null;
    })
    .filter((item): item is { key: string; value: string } => Boolean(item));

  const items = Array.isArray(record.items)
    ? record.items
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const row = item as Record<string, unknown>;
        return {
          name: stringValue(row.name ?? row.description),
          quantity: stringValue(row.quantity),
          unit: stringValue(row.unit),
          unit_price: stringValue(row.unit_price),
          line_total: stringValue(row.line_total ?? row.total),
          details: stringValue(row.details),
        };
      })
      .filter((item): item is ExtractionPayload["items"][number] =>
        Boolean(item && Object.values(item).some((value) => value.length > 0)),
      )
    : [];

  const missingFields = Array.isArray(record.missing_fields)
    ? record.missing_fields.map(stringValue).filter(Boolean)
    : [];
  const confidence = Number(record.confidence);

  return {
    type: stringValue(record.type) || "invoice",
    employee_name: "",
    employee_id: "",
    contract_type: "",
    contract_start_date: "",
    contract_end_date: "",
    base_salary: "",
    commission_rate: "",
    branch_name: stringValue(record.vendor_name),
    notes: stringValue(record.notes),
    missing_fields: missingFields,
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0,
    dynamic_fields: [
      ...dynamicFields,
      { key: "invoice_number", value: stringValue(record.invoice_number) },
      { key: "invoice_date", value: stringValue(record.invoice_date) },
      { key: "vendor_name", value: stringValue(record.vendor_name) },
      { key: "vendor_tax_number", value: stringValue(record.vendor_tax_number) },
      { key: "customer_name", value: stringValue(record.customer_name) },
      { key: "currency", value: stringValue(record.currency) },
      { key: "subtotal", value: stringValue(record.subtotal) },
      { key: "tax", value: stringValue(record.tax) },
      { key: "total", value: stringValue(record.total) },
    ].filter((field) => field.key && field.value),
    items,
  };
}

function buildExpenseSuggestion(extraction: ExtractionPayload): ExpenseSuggestion {
  const amountCandidates = [
    getDynamicFieldValue(extraction, ["total"]),
    getDynamicFieldValue(extraction, ["grand_total"]),
    getDynamicFieldValue(extraction, ["total_amount", "invoice_total"]),
    getDynamicFieldValue(extraction, ["subtotal"]),
    getDynamicFieldValue(extraction, ["amount", "paid_amount", "net_total"]),
  ];

  let amount =
    amountCandidates
      .map(parseAmount)
      .find((value): value is number => value !== null) ?? null;

  if (amount === null && extraction.items.length > 0) {
    const sum = extraction.items.reduce((total, item) => {
      const lineTotal =
        parseAmount(item.line_total) ??
        (() => {
          const qty = parseAmount(item.quantity);
          const unitPrice = parseAmount(item.unit_price);
          if (qty === null || unitPrice === null) return null;
          return qty * unitPrice;
        })();

      return total + (lineTotal ?? 0);
    }, 0);

    if (sum > 0) {
      amount = Math.round(sum * 100) / 100;
    }
  }

  const vendor =
    getDynamicFieldValue(extraction, [
      "vendor_name",
      "supplier_name",
      "seller_name",
      "merchant_name",
      "store_name",
    ]) || extraction.branch_name || null;

  const invoiceNumber = getDynamicFieldValue(extraction, [
    "invoice_number",
    "reference_number",
  ]);

  const itemDescriptions = extraction.items
    .map((item) => stringValue(item.name))
    .filter(Boolean)
    .join(", ");

  const descriptionParts = [
    itemDescriptions,
    vendor ?? "",
    invoiceNumber ? `Invoice number: ${invoiceNumber}` : "",
  ].filter(Boolean);

  const notes = extraction.notes.trim() || null;
  const categoryText = [vendor ?? "", itemDescriptions, notes ?? ""].join(" ");

  return {
    amount,
    vendor,
    description: descriptionParts.length > 0 ? descriptionParts.join(" - ") : notes,
    expense_date:
      parseInvoiceDate(
        getDynamicFieldValue(extraction, ["invoice_date", "issue_date", "date_of_issue"]),
      ) ?? null,
    category: inferExpenseCategory(categoryText),
  };
}

async function callGemini({
  file,
  locale,
}: {
  file: File;
  locale: "ar" | "en";
}) {
  const apiKey = getGeminiApiKey();
  const model = getGeminiModel();
  if (!apiKey) {
    throw new Error("missing_gemini_api_key");
  }

  const mimeType = file.type || "application/octet-stream";
  const bytes = new Uint8Array(await file.arrayBuffer());
  const base64Data = bytesToBase64(bytes);

  const prompt =
    locale === "ar"
      ? [
          "أنت محلل فواتير ومصاريف فقط.",
          "استخرج بيانات الفاتورة أو الإيصال بدقة وبشكل مختصر.",
          "أعد البيانات المنظمة فقط حسب الـ schema المحدد.",
          "إذا لم تجد القيمة أرجع سلسلة فارغة أو مصفوفة فارغة حسب النوع.",
          "كل القيم النصية يجب أن تكون في سطر واحد بدون أسطر جديدة وبدون تكرار فراغات.",
          "اجعل vendor_name و customer_name و notes قصيرة ومقروءة.",
          "لا تستخرج بيانات موارد بشرية أو عقود أو هويات.",
        ].join("\n")
      : [
          "You extract invoice and expense receipt data only.",
          "Return structured data only according to the provided schema.",
          "Use empty strings or empty arrays when the value is missing.",
          "All string fields must be single-line plain text with no repeated whitespace and no line breaks.",
          "Keep vendor_name, customer_name, and notes concise and readable.",
          "Do not extract HR documents, contracts, IDs, or passports.",
        ].join("\n");

  const payload = {
    systemInstruction: {
      parts: [{ text: prompt }],
    },
    contents: [
      {
        role: "user",
        parts: [
          { text: locale === "ar" ? "حلل هذه الفاتورة" : "Analyze this invoice" },
          {
            inlineData: {
              mimeType,
              data: base64Data,
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 1024,
      responseMimeType: "application/json",
      responseSchema: {
        type: "object",
        properties: {
          type: { type: "string" },
          invoice_number: { type: "string" },
          invoice_date: { type: "string" },
          vendor_name: { type: "string" },
          vendor_tax_number: { type: "string" },
          customer_name: { type: "string" },
          currency: { type: "string" },
          subtotal: { type: "string" },
          tax: { type: "string" },
          total: { type: "string" },
          notes: { type: "string" },
          missing_fields: {
            type: "array",
            items: { type: "string" },
          },
          confidence: { type: "number" },
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                quantity: { type: "string" },
                unit_price: { type: "string" },
                line_total: { type: "string" },
              },
              required: [
                "name",
                "quantity",
                "unit_price",
                "line_total",
              ],
            },
          },
        },
        required: [
          "type",
          "invoice_number",
          "invoice_date",
          "vendor_name",
          "vendor_tax_number",
          "customer_name",
          "currency",
          "subtotal",
          "tax",
          "total",
          "notes",
          "missing_fields",
          "confidence",
          "items",
        ],
      },
    },
  };

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`gemini_failed:${response.status}:${body}`);
  }

  const data = await response.json();
  const parts = Array.isArray(data?.candidates?.[0]?.content?.parts)
    ? data.candidates[0].content.parts
    : [];
  const textPart = parts.find(
    (part: unknown) =>
      part &&
      typeof part === "object" &&
      typeof (part as Record<string, unknown>).text === "string",
  ) as Record<string, unknown> | undefined;
  const parsed = extractJson(typeof textPart?.text === "string" ? textPart.text : "");
  if (!parsed) {
    const finishReason = stringValue(data?.candidates?.[0]?.finishReason);
    const preview = stringValue(textPart?.text).slice(0, 300);
    throw new Error(`gemini_invalid_json:${finishReason}:${preview}`);
  }

  return {
    parsed,
    model: data?.modelVersion ?? data?.model ?? model,
    usage: data?.usageMetadata ?? data?.usage ?? null,
  };
}

const handler = async (req: Request): Promise<Response> => {
  const totalStartedAt = getNow();
  const timings: Record<string, number> = {};

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
  }

  try {
    const authStartedAt = getNow();
    const user = await assertAuthenticated(req);
    timings.auth_ms = elapsedMs(authStartedAt);
    if (!user) {
      return jsonResponse({ ok: false, error: "unauthorized", timings }, 401);
    }

    const permissionStartedAt = getNow();
    const hasPermission = await canWriteDocuments(user);
    timings.permission_ms = elapsedMs(permissionStartedAt);
    if (!hasPermission) {
      return jsonResponse({ ok: false, error: "forbidden", timings }, 403);
    }

    const formData = await req.formData();
    const locale = getLocale(formData);
    const file = formData.get("file");

    if (!(file instanceof File)) {
      return jsonResponse({ ok: false, error: "file_required", timings }, 400);
    }

    if (!SUPPORTED_MIME_TYPES.has(file.type)) {
      return jsonResponse(
        {
          ok: false,
          error: "unsupported_file_type",
          supported_types: Array.from(SUPPORTED_MIME_TYPES),
          timings,
        },
        415,
      );
    }

    if (file.size <= 0 || file.size > MAX_FILE_SIZE_BYTES) {
      return jsonResponse(
        {
          ok: false,
          error: "file_too_large",
          max_size_bytes: MAX_FILE_SIZE_BYTES,
          timings,
        },
        413,
      );
    }

    const aiStartedAt = getNow();
    const gemini = await callGemini({ file, locale });
    timings.ai_ms = elapsedMs(aiStartedAt);
    timings.total_ms = elapsedMs(totalStartedAt);

    const extraction = normalizeExtraction(gemini.parsed);
    const expenseSuggestion = buildExpenseSuggestion(extraction);

    return jsonResponse({
      ok: true,
      provider_used: "gemini",
      model_used: gemini.model,
      extraction,
      expense_suggestion: expenseSuggestion,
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
    console.error("invoice_ai_error", error);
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
