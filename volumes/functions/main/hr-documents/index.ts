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
const DEFAULT_GEMINI_MODEL = "gemini-2.5-pro";
const GEMINI_FUNCTION_NAME = "submit_hr_document_extraction";
const REQUIRE_AUTH =
  (Deno.env.get("HR_DOCUMENTS_EDGE_REQUIRE_AUTH") ?? "true").toLowerCase() !==
  "false";

const GEMINI_FUNCTION_PARAMETERS = {
  type: "object",
  properties: {
    type: { type: "string" },
    employee_name: { type: "string" },
    employee_id: { type: "string" },
    contract_type: { type: "string" },
    contract_start_date: { type: "string" },
    contract_end_date: { type: "string" },
    base_salary: { type: "string" },
    commission_rate: { type: "string" },
    branch_name: { type: "string" },
    notes: { type: "string" },
    missing_fields: {
      type: "array",
      items: { type: "string" },
    },
    confidence: { type: "number" },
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
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          quantity: { type: "string" },
          unit: { type: "string" },
          unit_price: { type: "string" },
          line_total: { type: "string" },
          details: { type: "string" },
        },
        required: ["name", "quantity", "unit", "unit_price", "line_total", "details"],
      },
    },
  },
  required: [
    "type",
    "employee_name",
    "employee_id",
    "contract_type",
    "contract_start_date",
    "contract_end_date",
    "base_salary",
    "commission_rate",
    "branch_name",
    "notes",
    "missing_fields",
    "confidence",
    "dynamic_fields",
    "items",
  ],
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

function getBearerToken(req: Request) {
  const authHeader = req.headers.get("authorization")?.trim() || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return "";
  return authHeader.slice(7).trim();
}

function getGeminiApiKey() {
  return (
    Deno.env.get("HR_DOCUMENTS_GEMINI_API_KEY") ||
    Deno.env.get("GEMINI_API_KEY") ||
    Deno.env.get("GOOGLE_API_KEY") ||
    ""
  ).trim();
}

function getGeminiModel() {
  return (
    Deno.env.get("HR_DOCUMENTS_GEMINI_MODEL") ||
    Deno.env.get("GEMINI_MODEL") ||
    DEFAULT_GEMINI_MODEL
  ).trim();
}

function getLocale(formData: FormData) {
  return String(formData.get("locale") || "ar") === "en" ? "en" : "ar";
}

type AuthenticatedUser = {
  id: string;
  app_metadata?: Record<string, unknown>;
  user_metadata?: Record<string, unknown>;
};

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
    console.error("hr_documents_edge_owner_permission_check_failed", ownerError);
  }
  if (ownerTenant) return true;

  const { data, error } = await supabase
    .from("permissions")
    .select("documents_write")
    .eq("user_id", user.id)
    .eq("tenant_id", tenantId)
    .maybeSingle<{ documents_write: boolean | null }>();

  if (error) {
    console.error("hr_documents_edge_permission_check_failed", error);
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

function extractFunctionArgs(payload: unknown): unknown {
  if (!payload || typeof payload !== "object") return null;
  const root = payload as Record<string, unknown>;

  const topLevelCalls = Array.isArray(root.functionCalls) ? root.functionCalls : [];
  for (const call of topLevelCalls) {
    if (!call || typeof call !== "object") continue;
    const record = call as Record<string, unknown>;
    if (record.name !== GEMINI_FUNCTION_NAME) continue;
    if ("args" in record) return record.args;
  }

  const candidates = Array.isArray(root.candidates) ? root.candidates : [];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const content = (candidate as Record<string, unknown>).content;
    if (!content || typeof content !== "object") continue;
    const parts = Array.isArray((content as Record<string, unknown>).parts)
      ? ((content as Record<string, unknown>).parts as unknown[])
      : [];
    for (const part of parts) {
      if (!part || typeof part !== "object") continue;
      const functionCall = (part as Record<string, unknown>).functionCall;
      if (!functionCall || typeof functionCall !== "object") continue;
      const call = functionCall as Record<string, unknown>;
      if (call.name !== GEMINI_FUNCTION_NAME) continue;
      if ("args" in call) return call.args;
    }
  }

  return null;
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

function getDynamicFieldValue(
  extraction: ExtractionPayload,
  keys: string[],
) {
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
    const decimalSeparator = digits[decimalIndex];
    const integerPart = digits
      .slice(0, decimalIndex)
      .replace(/[,.]/g, "");
    const decimalPart = digits
      .slice(decimalIndex + 1)
      .replace(/[,.]/g, "");
    return decimalPart
      ? `${integerPart}${decimalSeparator === "," ? "." : "."}${decimalPart}`
      : integerPart;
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

function normalizeExtraction(raw: unknown): ExtractionPayload {
  const record =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const dynamicFields = Array.isArray(record.dynamic_fields)
    ? record.dynamic_fields
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const field = item as Record<string, unknown>;
        const key = stringValue(field.key);
        const value = stringValue(field.value);
        return key || value ? { key, value } : null;
      })
      .filter((item): item is { key: string; value: string } => Boolean(item))
    : [];

  const items = Array.isArray(record.items)
    ? record.items
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const row = item as Record<string, unknown>;
        return {
          name: stringValue(row.name),
          quantity: stringValue(row.quantity),
          unit: stringValue(row.unit),
          unit_price: stringValue(row.unit_price),
          line_total: stringValue(row.line_total),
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
    type: stringValue(record.type) || "other",
    employee_name: stringValue(record.employee_name),
    employee_id: stringValue(record.employee_id),
    contract_type: stringValue(record.contract_type),
    contract_start_date: stringValue(record.contract_start_date),
    contract_end_date: stringValue(record.contract_end_date),
    base_salary: stringValue(record.base_salary),
    commission_rate: stringValue(record.commission_rate),
    branch_name: stringValue(record.branch_name),
    notes: stringValue(record.notes),
    missing_fields: missingFields,
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0,
    dynamic_fields: dynamicFields,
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
    ]) ||
    extraction.branch_name ||
    null;

  const invoiceNumber =
    getDynamicFieldValue(extraction, ["invoice_number", "reference_number"]) ||
    null;

  const itemDescriptions = extraction.items
    .map((item) => item.name.trim())
    .filter(Boolean)
    .join("، ");

  const descriptionParts = [
    itemDescriptions,
    vendor ?? "",
    invoiceNumber ? `Invoice number: ${invoiceNumber}` : "",
  ].filter(Boolean);

  const description =
    descriptionParts.join(" - ") || stringValue(extraction.notes) || null;

  const expenseDate =
    parseInvoiceDate(
      getDynamicFieldValue(extraction, [
        "invoice_date",
        "issue_date",
        "date_of_issue",
      ]) || extraction.contract_start_date,
    ) || null;

  const category = inferExpenseCategory(
    [vendor ?? "", itemDescriptions, extraction.notes].join(" "),
  );

  return {
    amount,
    vendor,
    description,
    expense_date: expenseDate,
    category,
  };
}

function mapProviderError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const statusMatch = message.match(/gemini_native_generate_failed:(\d{3})/);
  const upstreamStatus = statusMatch?.[1]
    ? Number.parseInt(statusMatch[1], 10)
    : null;

  if (upstreamStatus === 401 || upstreamStatus === 403) {
    return { error: "provider_auth_failed", status: 401 };
  }
  if (upstreamStatus === 429) {
    return { error: "provider_rate_limited", status: 429 };
  }
  if (upstreamStatus && upstreamStatus >= 400 && upstreamStatus < 500) {
    return { error: "provider_request_invalid", status: 400 };
  }
  if (upstreamStatus && upstreamStatus >= 500) {
    return { error: "provider_timeout", status: 504 };
  }
  if (
    message.includes("gemini_function_call_missing") ||
    message.includes("gemini_function_call_invalid_arguments")
  ) {
    return { error: "provider_response_invalid", status: 502 };
  }

  return { error: "internal_error", status: 500 };
}

async function callGemini(file: File, locale: "ar" | "en", apiKey: string) {
  const model = getGeminiModel();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const base64Data = bytesToBase64(bytes);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model,
  )}:generateContent`;

  const requestBody = {
    contents: [
      {
        role: "user",
        parts: [
          {
            text:
              `${locale === "ar" ? "User language is Arabic." : "User language is English."} ` +
              "Extract all visible values from the document. " +
              "You must respond only with a function call to submit_hr_document_extraction. " +
              "Always include top-level type using fixed values: employment_contract, invoice, residency_iqama, work_permit, national_id, passport, health_insurance, medical_report, certificate, policy, other. " +
              "If this is a passport, always fill dynamic_fields keys: passport_number, surname, given_names, nationality, country_code, sex, profession, date_of_birth, place_of_birth, place_of_issue, issue_authority, issue_date, expiry_date, and parse MRZ lines if present. " +
              "For passport documents, never leave sex empty when visible and never hide core passport fields inside notes. " +
              "Convert any Hijri date to Gregorian ISO date (YYYY-MM-DD) in returned fields whenever possible. " +
              "For invoices, include detailed items array entries with name, quantity, unit, unit_price, line_total, and details for each row.",
          },
          {
            inlineData: {
              mimeType: file.type || "application/octet-stream",
              data: base64Data,
            },
          },
        ],
      },
    ],
    tools: [
      {
        functionDeclarations: [
          {
            name: GEMINI_FUNCTION_NAME,
            description:
              "Return a complete structured extraction payload for the provided HR document.",
            parameters: GEMINI_FUNCTION_PARAMETERS,
          },
        ],
      },
    ],
    toolConfig: {
      functionCallingConfig: {
        mode: "ANY",
        allowedFunctionNames: [GEMINI_FUNCTION_NAME],
      },
    },
    generationConfig: {
      temperature: 0,
    },
  };

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(requestBody),
  });
  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(`gemini_native_generate_failed:${response.status}:${responseText.slice(0, 320)}`);
  }

  const payload = JSON.parse(responseText) as unknown;
  const args = extractFunctionArgs(payload);
  if (!args) {
    throw new Error("gemini_function_call_missing");
  }

  return {
    model,
    extraction: normalizeExtraction(args),
  };
}

async function handler(req: Request) {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
  }

  try {
    const user = await assertAuthenticated(req);
    if (!user) {
      return jsonResponse({ ok: false, error: "unauthorized" }, 401);
    }
    if (!(await canWriteDocuments(user))) {
      return jsonResponse({ ok: false, error: "forbidden" }, 403);
    }

    const apiKey = getGeminiApiKey();
    if (!apiKey) {
      return jsonResponse({ ok: false, error: "missing_provider_key" }, 503);
    }

    const formData = await req.formData();
    const file = formData.get("file");
    const locale = getLocale(formData);

    if (!(file instanceof File)) {
      return jsonResponse({ ok: false, error: "missing_file" }, 400);
    }
    if (!file.size) {
      return jsonResponse({ ok: false, error: "empty_file" }, 400);
    }
    if (file.size > MAX_FILE_SIZE_BYTES) {
      return jsonResponse(
        { ok: false, error: "file_too_large", max_bytes: MAX_FILE_SIZE_BYTES },
        413,
      );
    }
    if (!SUPPORTED_MIME_TYPES.has(file.type)) {
      return jsonResponse(
        { ok: false, error: "unsupported_file_type", mime_type: file.type },
        415,
      );
    }

    const result = await callGemini(file, locale, apiKey);
    return jsonResponse({
      ok: true,
      provider_used: "gemini",
      model_used: result.model,
      extraction: result.extraction,
      expense_suggestion: buildExpenseSuggestion(result.extraction),
      file: {
        name: file.name || "",
        type: file.type || "",
        size: file.size,
      },
    });
  } catch (error) {
    console.error("hr_documents_edge_extract_failed", error);
    const mappedError = mapProviderError(error);
    return jsonResponse({ ok: false, error: mappedError.error }, mappedError.status);
  }
}

if (import.meta.main) {
  serve(handler);
}

export default handler;
