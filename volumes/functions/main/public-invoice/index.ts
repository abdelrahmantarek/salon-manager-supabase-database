import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { verifyInvoiceToken } from "../_shared/invoice_token.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

type AppointmentRpcRow = {
  appointment_json?: Record<string, unknown> | null;
  payments?: Record<string, unknown>[] | null;
  services?: Record<string, unknown>[] | null;
  products?: Record<string, unknown>[] | null;
};

type AppointmentPayload = Record<string, unknown> & {
  id: string;
  appointment_date: string;
  start_time: string;
  end_time: string;
  created_at: string;
  total_price?: number | null;
  price_adjustment?: number | null;
  discount?: number | null;
  final_price?: number | null;
  total_paid?: number | null;
  deposit_paid?: number | null;
  remaining_due?: number | null;
  total_duration?: number | null;
  extra_duration_minutes?: number | null;
  notes?: string | null;
  payments?: Record<string, unknown>[];
  services?: Record<string, unknown>[];
  products?: Record<string, unknown>[];
};

const buildHeaders = (apiKey: string) => ({
  apikey: apiKey,
  Authorization: `Bearer ${apiKey}`,
  "Content-Type": "application/json",
});

const fetchJson = async (url: string, init: RequestInit) => {
  const response = await fetch(url, init);
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`http_${response.status}:${body}`);
  }
  return response.json();
};

const isUuid = (value: string | null | undefined) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

const getQueryParam = (req: Request, key: string) => {
  const url = new URL(req.url);
  return url.searchParams.get(key) ?? "";
};

const toNumber = (value: unknown) => {
  const numberValue = Number(value ?? 0);
  return Number.isFinite(numberValue) ? numberValue : 0;
};

const roundMoney = (value: number) =>
  Math.round((Number(value) || 0) * 100) / 100;

const fetchBusinessInfoByBranch = async ({
  supabaseUrl,
  headers,
  branch,
}: {
  supabaseUrl: string;
  headers: Record<string, string>;
  branch: Record<string, unknown>;
}) => {
  const loadByField = async (field: "user_id" | "tenant_id", value: unknown) => {
    if (!isUuid(typeof value === "string" ? value : null)) {
      return null;
    }

    const infoUrl = new URL(`${supabaseUrl}/rest/v1/business_info`);
    infoUrl.searchParams.set("select", "*");
    infoUrl.searchParams.set(field, `eq.${value}`);
    infoUrl.searchParams.set("limit", "1");

    const infoRows = await fetchJson(infoUrl.toString(), {
      method: "GET",
      headers,
    });

    return Array.isArray(infoRows) ? infoRows[0] ?? null : null;
  };

  const ownerBusinessInfo = await loadByField("user_id", branch.owner_id);
  if (ownerBusinessInfo) {
    return ownerBusinessInfo;
  }

  return loadByField("tenant_id", branch.tenant_id);
};

const normalizeAppointmentRow = (row: AppointmentRpcRow): AppointmentPayload | null => {
  if (!row?.appointment_json || typeof row.appointment_json !== "object") {
    return null;
  }

  return {
    ...row.appointment_json,
    payments: Array.isArray(row.payments) ? row.payments : [],
    services: Array.isArray(row.services) ? row.services : [],
    products: Array.isArray(row.products) ? row.products : [],
  } as AppointmentPayload;
};

const sortAppointmentsForInvoice = (appointments: AppointmentPayload[]) =>
  [...appointments].sort((a, b) => {
    const dateDiff =
      new Date(a.appointment_date).getTime() -
      new Date(b.appointment_date).getTime();
    if (dateDiff !== 0) return dateDiff;

    const timeDiff = String(a.start_time || "").localeCompare(
      String(b.start_time || ""),
    );
    if (timeDiff !== 0) return timeDiff;

    return String(a.created_at || "").localeCompare(String(b.created_at || ""));
  });

const mergeAppointmentsForCustomerInvoice = (
  appointments: AppointmentPayload[],
): AppointmentPayload | null => {
  if (appointments.length === 0) {
    return null;
  }

  const orderedAppointments = sortAppointmentsForInvoice(appointments);
  const primaryAppointment = orderedAppointments[0];
  const lastAppointment = orderedAppointments[orderedAppointments.length - 1];
  const uniquePayments = new Map<string, Record<string, unknown>>();
  const combinedServices: Record<string, unknown>[] = [];
  const uniqueProducts = new Map<string, Record<string, unknown>>();
  const notes = new Set<string>();

  let totalPrice = 0;
  let priceAdjustment = 0;
  let discount = 0;
  let finalPrice = 0;
  let totalPaid = 0;
  let depositPaid = 0;
  let remainingDue = 0;
  let totalDuration = 0;
  let extraDurationMinutes = 0;

  for (const appointment of orderedAppointments) {
    totalPrice += toNumber(appointment.total_price);
    priceAdjustment += toNumber(appointment.price_adjustment);
    discount += toNumber(appointment.discount);
    finalPrice += toNumber(appointment.final_price);
    totalPaid += toNumber(appointment.total_paid);
    depositPaid += toNumber(appointment.deposit_paid);
    remainingDue += toNumber(appointment.remaining_due);
    totalDuration += toNumber(appointment.total_duration);
    extraDurationMinutes += toNumber(appointment.extra_duration_minutes);

    const trimmedNotes = String(appointment.notes || "").trim();
    if (trimmedNotes) {
      notes.add(trimmedNotes);
    }

    for (const payment of appointment.payments ?? []) {
      const paymentId = String(payment.id || "");
      if (paymentId && !uniquePayments.has(paymentId)) {
        uniquePayments.set(paymentId, payment);
      }
    }

    const orderedServices = [...(appointment.services ?? [])].sort(
      (a, b) => toNumber(a.service_order) - toNumber(b.service_order),
    );
    combinedServices.push(...orderedServices);

    for (const product of appointment.products ?? []) {
      const productKey =
        String(product.id || "") ||
        `${String(product.appointment_id || "")}:${String(product.product_id || "")}:${String(product.created_at || "")}`;
      if (productKey && !uniqueProducts.has(productKey)) {
        uniqueProducts.set(productKey, product);
      }
    }
  }

  return {
    ...primaryAppointment,
    end_time: lastAppointment.end_time || primaryAppointment.end_time,
    total_duration: totalDuration,
    extra_duration_minutes: extraDurationMinutes,
    total_price: roundMoney(totalPrice),
    price_adjustment: roundMoney(priceAdjustment),
    discount: roundMoney(discount),
    final_price: roundMoney(finalPrice),
    total_paid: roundMoney(totalPaid),
    deposit_paid: roundMoney(depositPaid),
    remaining_due: roundMoney(Math.max(0, remainingDue)),
    notes: [...notes].join("\n"),
    payments: [...uniquePayments.values()].sort((a, b) =>
      String(a.created_at || "").localeCompare(String(b.created_at || "")),
    ),
    services: combinedServices,
    products: [...uniqueProducts.values()],
  };
};

const handler = async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "GET") {
    return new Response(JSON.stringify({ ok: false, error: "method_not_allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const appointmentId = getQueryParam(req, "id");
    const token = getQueryParam(req, "token");

    if (!appointmentId || !token) {
      return new Response(JSON.stringify({ ok: false, error: "missing_params" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const isValid = await verifyInvoiceToken(appointmentId, token);
    if (!isValid) {
      return new Response(JSON.stringify({ ok: false, error: "invalid_token" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    if (!supabaseUrl || !serviceRoleKey) {
      return new Response(JSON.stringify({ ok: false, error: "missing_env" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const headers = buildHeaders(serviceRoleKey);
    const rpcUrl = `${supabaseUrl}/rest/v1/rpc/get_appointments_with_filters`;
    const rpcData = await fetchJson(rpcUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ p_ids: [appointmentId], p_limit: 1 }),
    });

    const rows = (rpcData ?? []) as AppointmentRpcRow[];
    if (!rows.length || !rows[0]?.appointment_json) {
      return new Response(JSON.stringify({ ok: false, error: "not_found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const primaryAppointment = normalizeAppointmentRow(rows[0]);
    if (!primaryAppointment) {
      return new Response(JSON.stringify({ ok: false, error: "not_found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const bookingGroupId = String(primaryAppointment.booking_group_id || "").trim();
    let appointment = primaryAppointment;

    if (bookingGroupId) {
      const groupedUrl = new URL(`${supabaseUrl}/rest/v1/appointments`);
      groupedUrl.searchParams.set("select", "id,appointment_date,start_time,created_at");
      groupedUrl.searchParams.set("booking_group_id", `eq.${bookingGroupId}`);
      groupedUrl.searchParams.set("is_deleted", "eq.false");
      groupedUrl.searchParams.set("order", "appointment_date.asc,start_time.asc,created_at.asc");

      const groupedRows = await fetchJson(groupedUrl.toString(), {
        method: "GET",
        headers,
      });
      const groupedIds = Array.isArray(groupedRows)
        ? groupedRows
            .map((row) =>
              row && typeof row === "object" ? String((row as Record<string, unknown>).id || "") : "",
            )
            .filter(Boolean)
        : [];

      if (groupedIds.length > 1) {
        const groupedRpcData = await fetchJson(rpcUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({ p_ids: groupedIds, p_limit: groupedIds.length }),
        });
        const groupedAppointments = ((groupedRpcData ?? []) as AppointmentRpcRow[])
          .map(normalizeAppointmentRow)
          .filter((value): value is AppointmentPayload => value !== null);
        const mergedAppointment = mergeAppointmentsForCustomerInvoice(
          groupedAppointments,
        );
        if (mergedAppointment) {
          appointment = mergedAppointment;
        }
      }
    }

    const branchId = appointment.branch_id as
      | string
      | null
      | undefined;

    let businessInfo: Record<string, unknown> | null = null;

    if (branchId) {
      const branchUrl = new URL(`${supabaseUrl}/rest/v1/branches`);
      branchUrl.searchParams.set(
        "select",
        "id,name,address,city,phone_number,owner_id,tenant_id,tax_rate,apply_tax",
      );
      branchUrl.searchParams.set("id", `eq.${branchId}`);
      branchUrl.searchParams.set("limit", "1");
      const branchRows = await fetchJson(branchUrl.toString(), {
        method: "GET",
        headers,
      });
      const branch = Array.isArray(branchRows) ? branchRows[0] : null;

      if (branch) {
        const bInfo = await fetchBusinessInfoByBranch({
          supabaseUrl,
          headers,
          branch,
        });

        businessInfo = {
          name: bInfo?.salon_name ?? "Salon Manager",
          address: branch.address ?? bInfo?.business_address ?? "",
          phone: branch.phone_number ?? bInfo?.salon_phone ?? "",
          vat_number: bInfo?.vat_number ?? "",
          social_media: bInfo?.social_media ?? "",
          snapchat: bInfo?.snapchat ?? "",
          instagram: bInfo?.instagram ?? "",
          tiktok: bInfo?.tiktok ?? "",
          facebook: bInfo?.facebook ?? "",
          email: bInfo?.salon_email ?? "",
          logo: bInfo?.logo_url ?? null,
          tax_rate: branch.tax_rate ?? bInfo?.tax_rate ?? 0,
          apply_tax: branch.apply_tax ?? bInfo?.apply_tax ?? true,
        };
      }
    }

    if (!businessInfo) {
      businessInfo = {
        name: "Salon Manager",
        address: "",
        phone: "",
        vat_number: "",
        social_media: "",
        snapchat: "",
        instagram: "",
        tiktok: "",
        facebook: "",
        email: "",
        logo: null,
        tax_rate: 0,
        apply_tax: true,
      };
    }

    return new Response(JSON.stringify({ ok: true, appointment, businessInfo }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("public_invoice_error", error);
    const message = error instanceof Error ? error.message : "internal_error";
    return new Response(JSON.stringify({ ok: false, error: message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
};

if (import.meta.main) {
  serve(handler)
}

export default handler
