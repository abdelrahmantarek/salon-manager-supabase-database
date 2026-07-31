import { createClient } from "jsr:@supabase/supabase-js@2";
import { parsePhoneNumberFromString, type CountryCode } from "npm:libphonenumber-js";
import { corsHeaders } from "../_shared/cors.ts";

type ImportRowInput = {
  name?: string;
  phone_number?: string;
  country_code?: string | null;
  email?: string | null;
  notes?: string | null;
  date_of_birth?: string | null;
};

type RowResult = {
  row_number: number;
  status: "valid" | "invalid" | "duplicate" | "inserted" | "failed";
  message: string;
  values: ImportRowInput;
};

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function normalizeText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

const COUNTRY_HINTS: Record<string, CountryCode> = {
  sa: "SA",
  saudi: "SA",
  saudiarabia: "SA",
  السعودية: "SA",
  eg: "EG",
  egypt: "EG",
  مصر: "EG",
  ae: "AE",
  uae: "AE",
  الامارات: "AE",
  الإمارات: "AE",
  kw: "KW",
  kuwait: "KW",
  الكويت: "KW",
  qa: "QA",
  qatar: "QA",
  قطر: "QA",
  bh: "BH",
  bahrain: "BH",
  البحرين: "BH",
  om: "OM",
  oman: "OM",
  عمان: "OM",
  jo: "JO",
  jordan: "JO",
  الأردن: "JO",
  us: "US",
  usa: "US",
  gb: "GB",
  uk: "GB",
};

function resolvePhoneCountryHint(value: unknown): CountryCode | undefined {
  const key = normalizeText(value).toLowerCase().replace(/\s+/g, "");
  return COUNTRY_HINTS[key];
}

function sanitizePhoneToDigits(value: unknown): string {
  const raw = normalizeText(value);
  if (!raw) return "";
  return raw.replace(/[^\d]/g, "");
}

function normalizePhoneToE164(
  value: unknown,
  countryHint?: unknown,
): { e164: string | null; country: string | null } {
  const digits = sanitizePhoneToDigits(value);
  if (!digits) return { e164: null, country: null };

  const withoutIntlPrefix = digits.startsWith("00") ? digits.slice(2) : digits;
  const hint = resolvePhoneCountryHint(countryHint);

  const hasExplicitInternationalPrefix =
    normalizeText(value).trim().startsWith("+") || digits.startsWith("00");

  // 1) Parse with explicit hint from file (if provided).
  if (hint) {
    const parsedWithHint = parsePhoneNumberFromString(withoutIntlPrefix, hint);
    if (parsedWithHint && parsedWithHint.isValid()) {
      return {
        e164: parsedWithHint.number,
        country: parsedWithHint.country ?? hint,
      };
    }
  }

  // 2) If user entered an international number, try parsing as international.
  if (hasExplicitInternationalPrefix) {
    const asInternational = parsePhoneNumberFromString(`+${withoutIntlPrefix}`);
    if (asInternational && asInternational.isValid()) {
      return {
        e164: asInternational.number,
        country: asInternational.country ?? null,
      };
    }
  }

  // 3) For local numbers without explicit prefix, default to Saudi first.
  const parsedAsSaudi = parsePhoneNumberFromString(withoutIntlPrefix, "SA");
  if (parsedAsSaudi && parsedAsSaudi.isValid()) {
    return {
      e164: parsedAsSaudi.number,
      country: parsedAsSaudi.country ?? "SA",
    };
  }

  // 4) Final fallback: nearby countries.
  const fallbackHints: CountryCode[] = ["AE", "EG", "KW", "QA", "BH", "OM", "JO"];
  for (const fallbackHint of fallbackHints) {
    const parsed = parsePhoneNumberFromString(withoutIntlPrefix, fallbackHint);
    if (parsed && parsed.isValid()) {
      return {
        e164: parsed.number,
        country: parsed.country ?? fallbackHint,
      };
    }
  }

  return { e164: null, country: null };
}

function normalizeDate(value: unknown): string | null {
  const raw = normalizeText(value);
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

function validateEmail(value: string): boolean {
  if (!value) return true;
  return /^\S+@\S+\.\S+$/.test(value);
}

const handler = async (req: Request): Promise<Response> => {
  const MAX_IMPORT_ROWS = 50000;
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);

  try {
    const authHeader = req.headers.get("Authorization") ?? req.headers.get("authorization") ?? "";
    const tokenFromHeader = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : authHeader;
    const accessToken = tokenFromHeader.trim();
    if (!accessToken) return jsonResponse({ error: "missing_access_token" }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
      return jsonResponse({ error: "missing_supabase_env" }, 500);
    }

    const authClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false },
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
    });

    const { data: { user }, error: userError } = await authClient.auth.getUser(accessToken);
    if (userError || !user) return jsonResponse({ error: "unauthorized" }, 401);

    const tenantId = user.app_metadata?.tenant_id;
    if (!tenantId) return jsonResponse({ error: "missing_tenant_id" }, 400);

    const body = await req.json();
    const mode = body?.mode === "import" ? "import" : "preview";
    const branchId = normalizeText(body?.branch_id);
    const rows = Array.isArray(body?.rows) ? body.rows : [];

    if (!branchId) return jsonResponse({ error: "missing_branch_id" }, 400);
    if (!rows.length) return jsonResponse({ error: "empty_rows" }, 400);
    if (rows.length > MAX_IMPORT_ROWS) {
      return jsonResponse({ error: "too_many_rows", max: MAX_IMPORT_ROWS }, 400);
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });

    const normalizedRows: Array<
      ImportRowInput & { row_number: number; raw_phone_number: string }
    > = rows.map((row: Record<string, unknown>, index: number) => {
      const rawPhoneNumber = normalizeText(row?.phone_number);
      const normalizedPhone = normalizePhoneToE164(rawPhoneNumber, row?.country_code);
      return {
        row_number: Number(row?.row_number ?? index + 2),
        name: normalizeText(row?.name),
        phone_number: normalizedPhone.e164 || "",
        raw_phone_number: rawPhoneNumber,
        country_code:
          normalizeText(row?.country_code) || normalizedPhone.country || null,
        email: normalizeText(row?.email) || null,
        notes: normalizeText(row?.notes) || null,
        date_of_birth: normalizeDate(row?.date_of_birth),
      };
    });

    const invalidRowMessages = new Map<number, string[]>();
    for (const row of normalizedRows) {
      const issues: string[] = [];
      if (!row.name) issues.push("name_required");
      if (!row.phone_number) {
        issues.push(row.raw_phone_number ? "invalid_phone" : "phone_required");
      }
      if (row.email && !validateEmail(row.email)) issues.push("invalid_email");
      if (issues.length > 0) invalidRowMessages.set(row.row_number, issues);
    }

    const rowResults: RowResult[] = [];
    const insertPayload: Array<Record<string, unknown>> = [];

    for (const row of normalizedRows) {
      const rowIssues = invalidRowMessages.get(row.row_number);
      if (rowIssues) {
        rowResults.push({ row_number: row.row_number, status: "invalid", message: rowIssues.join(","), values: row });
        continue;
      }

      rowResults.push({ row_number: row.row_number, status: "valid", message: mode === "import" ? "ready_for_insert" : "valid", values: row });
      insertPayload.push({
        name: row.name,
        phone_number: row.phone_number,
        email: row.email,
        notes: row.notes,
        date_of_birth: row.date_of_birth,
        tenant_id: tenantId,
        branch_id: branchId,
        is_active: true,
      });
    }

    if (mode === "preview") {
      return jsonResponse({
        success: true,
        mode,
        summary: {
          total: normalizedRows.length,
          valid: rowResults.filter((row) => row.status === "valid").length,
          invalid: rowResults.filter((row) => row.status === "invalid").length,
          duplicate: rowResults.filter((row) => row.status === "duplicate").length,
        },
        rows: rowResults,
      });
    }

    if (!insertPayload.length) {
      return jsonResponse({ success: true, mode, summary: { total: normalizedRows.length, inserted: 0, failed: normalizedRows.length }, rows: rowResults });
    }

    const { data: insertedRows, error: insertError } = await supabaseAdmin
      .from("clients")
      .insert(insertPayload)
      .select("id");

    if (insertError) return jsonResponse({ error: "insert_failed", details: insertError.message }, 500);

    const insertedCount = insertedRows?.length ?? 0;
    let insertedIndex = 0;

    const finalRows = rowResults.map((row) => {
      if (row.status !== "valid") return row;
      if (insertedIndex < insertedCount) {
        insertedIndex += 1;
        return { ...row, status: "inserted" as const, message: "inserted" };
      }
      return { ...row, status: "failed" as const, message: "insert_failed" };
    });

    return jsonResponse({
      success: true,
      mode,
      summary: {
        total: normalizedRows.length,
        inserted: finalRows.filter((row) => row.status === "inserted").length,
        failed: finalRows.filter((row) => ["failed", "invalid", "duplicate"].includes(row.status)).length,
      },
      rows: finalRows,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "unexpected_error";
    return jsonResponse({ error: "unexpected_error", details: message }, 500);
  }
};

export default handler;
