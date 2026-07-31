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
const DEFAULT_GEMINI_FALLBACK_MODEL = "gemini-2.5-flash";
const REQUIRE_AUTH =
  (Deno.env.get("DATE_AI_EDGE_REQUIRE_AUTH") ?? "true").toLowerCase() !==
  "false";

type AuthenticatedUser = {
  id: string;
};

type DateExtraction = {
  raw_date_text: string;
  day: number;
  month: number;
  year: number;
  calendar: string;
  confidence: number;
  notes: string;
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
    Deno.env.get("DATE_AI_GEMINI_API_KEY") ||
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
    Deno.env.get("DATE_AI_GEMINI_MODEL") ||
    Deno.env.get("PRODUCT_AI_GEMINI_MODEL") ||
    Deno.env.get("GEMINI_MODEL") ||
    DEFAULT_GEMINI_MODEL
  ).trim();
}

function getGeminiFallbackModels(primaryModel: string) {
  const configured = (
    Deno.env.get("DATE_AI_GEMINI_FALLBACK_MODELS") ||
    Deno.env.get("GEMINI_FALLBACK_MODELS") ||
    DEFAULT_GEMINI_FALLBACK_MODEL
  )
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  return [primaryModel, ...configured].filter(
    (value, index, values) => values.indexOf(value) === index,
  );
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

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeTextValue(value: unknown) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

function normalizeDigits(value: string) {
  return value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 1632))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 1776));
}

function normalizeInteger(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }

  const text = normalizeDigits(normalizeTextValue(value));
  const match = text.match(/\d+/);
  return match ? Number.parseInt(match[0], 10) : 0;
}

function normalizeCalendar(value: unknown) {
  const text = normalizeTextValue(value).toLowerCase();
  if (!text) return "unknown";

  if (
    text.includes("hijri") ||
    text.includes("islamic") ||
    text.includes("هجري") ||
    text.includes("هـ")
  ) {
    return "hijri";
  }

  if (
    text.includes("gregorian") ||
    text.includes("ميلادي") ||
    text.includes("ad")
  ) {
    return "gregorian";
  }

  return "unknown";
}

function extractDatePartsFromText(rawText: string) {
  const normalized = normalizeDigits(rawText)
    .replace(/[^\d/.\- ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const patterns = [
    /(\d{4})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*(\d{1,2})/,
    /(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*(\d{4})/,
  ];

  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    if (!match) continue;

    if (pattern === patterns[0]) {
      return {
        year: Number.parseInt(match[1], 10),
        month: Number.parseInt(match[2], 10),
        day: Number.parseInt(match[3], 10),
      };
    }

    return {
      day: Number.parseInt(match[1], 10),
      month: Number.parseInt(match[2], 10),
      year: Number.parseInt(match[3], 10),
    };
  }

  return null;
}

function normalizeExtraction(payload: Partial<DateExtraction>) {
  const rawDateText = normalizeTextValue(payload.raw_date_text);
  const fallback = rawDateText ? extractDatePartsFromText(rawDateText) : null;

  return {
    raw_date_text: rawDateText,
    day: normalizeInteger(payload.day) || fallback?.day || 0,
    month: normalizeInteger(payload.month) || fallback?.month || 0,
    year: normalizeInteger(payload.year) || fallback?.year || 0,
    calendar: normalizeCalendar(payload.calendar),
    confidence:
      typeof payload.confidence === "number" &&
        Number.isFinite(payload.confidence)
        ? Math.min(1, Math.max(0, payload.confidence))
        : 0,
    notes: normalizeTextValue(payload.notes),
  };
}

function detectCalendar(extraction: ReturnType<typeof normalizeExtraction>) {
  if (extraction.calendar !== "unknown") {
    return extraction.calendar;
  }

  const text = normalizeDigits(extraction.raw_date_text).toLowerCase();
  if (
    text.includes("هجري") ||
    text.includes("هـ") ||
    text.includes("hijri") ||
    text.includes("islamic")
  ) {
    return "hijri";
  }

  if (
    text.includes("ميلادي") ||
    text.includes("gregorian") ||
    text.includes("ad")
  ) {
    return "gregorian";
  }

  if (extraction.year >= 1300 && extraction.year <= 1600) {
    return "hijri";
  }

  if (extraction.year >= 1900 && extraction.year <= 2100) {
    return "gregorian";
  }

  return "unknown";
}

function isValidDateParts(day: number, month: number, year: number) {
  return day >= 1 && day <= 31 && month >= 1 && month <= 12 && year >= 1;
}

function hijriToJulianDay(year: number, month: number, day: number) {
  return (
    day +
    Math.ceil(29.5 * (month - 1)) +
    (year - 1) * 354 +
    Math.floor((3 + 11 * year) / 30) +
    1948439
  );
}

function julianDayToGregorian(julianDay: number) {
  let l = julianDay + 68569;
  const n = Math.floor((4 * l) / 146097);
  l = l - Math.floor((146097 * n + 3) / 4);
  const i = Math.floor((4000 * (l + 1)) / 1461001);
  l = l - Math.floor((1461 * i) / 4) + 31;
  const j = Math.floor((80 * l) / 2447);
  const day = l - Math.floor((2447 * j) / 80);
  l = Math.floor(j / 11);
  const month = j + 2 - 12 * l;
  const year = 100 * (n - 49) + i + l;
  return { year, month, day };
}

function toIsoDate(year: number, month: number, day: number) {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function resolveExpireDate(
  extraction: ReturnType<typeof normalizeExtraction>,
) {
  if (!isValidDateParts(extraction.day, extraction.month, extraction.year)) {
    return null;
  }

  const detectedCalendar = detectCalendar(extraction);
  if (detectedCalendar === "hijri") {
    const gregorian = julianDayToGregorian(
      hijriToJulianDay(extraction.year, extraction.month, extraction.day),
    );

    if (!isValidDateParts(gregorian.day, gregorian.month, gregorian.year)) {
      return null;
    }

    return {
      detectedCalendar,
      isoDate: toIsoDate(gregorian.year, gregorian.month, gregorian.day),
    };
  }

  if (detectedCalendar === "gregorian") {
    return {
      detectedCalendar,
      isoDate: toIsoDate(extraction.year, extraction.month, extraction.day),
    };
  }

  return null;
}

function buildPrompt(locale: "ar" | "en") {
  if (locale === "en") {
    return `
You are extracting only the product expiry date from a photo.
Return JSON only and follow the response schema exactly.

Rules:
- Focus on expiry date only, not manufacturing date unless expiry is the only visible date clue.
- If multiple dates exist, prefer labels like EXP, Expiry, Exp Date, Best Before, Use Before.
- If the printed date is Hijri/Islamic, keep the original Hijri numbers in day/month/year and set calendar to "hijri".
- If the printed date is Gregorian, set calendar to "gregorian".
- If uncertain, leave day/month/year as 0 and calendar as "unknown".
`;
  }

  return `
أنت تستخرج فقط تاريخ انتهاء المنتج من الصورة.
أعد JSON فقط والتزم بالـ schema المحدد.

القواعد:
- ركز على تاريخ الانتهاء فقط وليس تاريخ الإنتاج إلا إذا لم يظهر غيره وكان هو الأقرب لتاريخ الانتهاء.
- إذا وجدت عدة تواريخ فاختر التاريخ المرتبط بعبارات مثل EXP أو تاريخ الانتهاء أو صالح حتى أو يفضل استخدامه قبل.
- إذا كان التاريخ هجريًا فاحتفظ بأرقام التاريخ الهجري في day/month/year واجعل calendar = "hijri".
- إذا كان التاريخ ميلاديًا فاجعل calendar = "gregorian".
- إذا لم تكن متأكدًا فاترك day/month/year = 0 و calendar = "unknown".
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

  const primaryModel = getGeminiModel();
  const models = getGeminiFallbackModels(primaryModel);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const inlineData = {
    mimeType: file.type,
    data: bytesToBase64(bytes),
  };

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
          raw_date_text: { type: "string" },
          day: { type: "number" },
          month: { type: "number" },
          year: { type: "number" },
          calendar: { type: "string" },
          confidence: { type: "number" },
          notes: { type: "string" },
        },
        required: [
          "raw_date_text",
          "day",
          "month",
          "year",
          "calendar",
          "confidence",
          "notes",
        ],
      },
    },
  };

  let lastError = "gemini_unavailable";

  for (const model of models) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const url =
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;

      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (response.ok) {
        const payload = await response.json();
        const candidate = payload?.candidates?.[0];
        const text = candidate?.content?.parts
          ?.map((part: { text?: string }) => part?.text ?? "")
          .join("")
          .trim();

        if (!text) {
          throw new Error("gemini_empty_response");
        }

        let parsed: DateExtraction;
        try {
          parsed = JSON.parse(text) as DateExtraction;
        } catch {
          throw new Error("gemini_invalid_json");
        }

        return {
          model,
          parsed,
          usage: payload?.usageMetadata ?? null,
        };
      }

      const responseText = await response.text().catch(() => "");
      lastError = `gemini_http_${response.status}:${responseText}`;
      const shouldRetry = [429, 500, 502, 503, 504].includes(response.status);
      const isLastAttempt = attempt >= 2;

      if (!shouldRetry || isLastAttempt) {
        break;
      }

      await sleep(450 * (attempt + 1));
    }
  }

  throw new Error(lastError);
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
    const resolved = resolveExpireDate(extraction);

    if (!resolved?.isoDate) {
      return jsonResponse({
        ok: false,
        error: "expire_date_not_detected",
        extraction,
        timings,
      }, 422);
    }

    return jsonResponse({
      ok: true,
      provider_used: "gemini",
      model_used: gemini.model,
      extraction,
      raw_date_text: extraction.raw_date_text,
      detected_calendar: resolved.detectedCalendar,
      expire_date_iso: resolved.isoDate,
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
    console.error("date_ai_error", error);
    const message = error instanceof Error ? error.message : "internal_error";
    const status = message.startsWith("gemini_http_503:")
      ? 503
      : message.startsWith("gemini_http_429:")
      ? 429
      : 500;
    return jsonResponse(
      {
        ok: false,
        error: message,
        timings,
      },
      status,
    );
  }
};

if (import.meta.main) {
  serve(handler);
}

export default handler;
