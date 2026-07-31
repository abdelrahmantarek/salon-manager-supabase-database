import { SupabaseClient } from "jsr:@supabase/supabase-js@2";

export interface EnrichedAppointment {
  // Appointment fields
  id: string;
  tenant_id: string;
  branch_id: string;
  staff_id: string | null;
  client_id: string;
  client_name: string; // Direct column from appointments table
  client_phone: string; // Direct column from appointments table
  appointment_date: string;
  start_time: string;
  end_time: string;
  status: string;
  branch_name?: string | null;
  branch_address?: string | null;
  branch_city?: string | null;
  branch_phone_number?: string | null;
  branch_google_maps_url?: string | null;
  // Enriched data
  staff?: {
    id: string | null;
    full_name: string;
    user_id?: string | null;
    phone_number?: string | null;
  } | null;
  client?: {
    id: string;
    full_name: string;
    phone_number: string;
  } | null;
  services?: {
    service_name: string;
  }[];
}

type AppointmentServiceItem = {
  service_name: string;
};

type AppointmentFullInfo = {
  id: string;
  tenant_id: string;
  branch_id: string | null;
  staff_id: string | null;
  client_id: string;
  client_name: string;
  client_phone: string;
  staff_name?: string | null;
  staff_phone?: string | null;
  staff_user_id?: string | null;
  appointment_date: string;
  start_time: string;
  end_time: string;
  status: string;
  branch_name?: string | null;
  branch_address?: string | null;
  branch_city?: string | null;
  branch_phone_number?: string | null;
  branch_google_maps_url?: string | null;
  services?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseServices(value: unknown): AppointmentServiceItem[] {
  if (!value) return [];

  let rawServices: unknown = value;

  if (typeof value === "string") {
    try {
      rawServices = JSON.parse(value);
    } catch {
      return [];
    }
  }

  if (!Array.isArray(rawServices)) return [];

  const items: AppointmentServiceItem[] = [];
  for (const item of rawServices) {
    if (isRecord(item) && typeof item.service_name === "string") {
      items.push({ service_name: item.service_name });
    }
  }

  return items;
}

export class AppointmentService {
  /**
   * Fetch appointment with enriched staff data
   * Appointments table already contains client_name and client_phone
   * We only need to fetch staff name from profiles
   */
  static async getEnrichedAppointment(
    supabase: SupabaseClient,
    appointmentId: string,
  ): Promise<EnrichedAppointment | null> {
    // 1. Fetch base appointment from appointments_full_info view
    const { data: appointment, error: aptError } = await supabase
      .from("appointments_full_info")
      .select("*")
      .eq("id", appointmentId)
      .single();

    if (aptError || !appointment) {
      console.error(
        "[AppointmentService] Failed to fetch appointment:",
        aptError,
      );
      return null;
    }

    const appointmentInfo = appointment as AppointmentFullInfo;
    const enriched: EnrichedAppointment = {
      id: appointmentInfo.id,
      tenant_id: appointmentInfo.tenant_id,
      branch_id: appointmentInfo.branch_id ?? "",
      staff_id: appointmentInfo.staff_id,
      client_id: appointmentInfo.client_id,
      client_name: appointmentInfo.client_name,
      client_phone: appointmentInfo.client_phone,
      appointment_date: appointmentInfo.appointment_date,
      start_time: appointmentInfo.start_time,
      end_time: appointmentInfo.end_time,
      status: appointmentInfo.status,
      branch_name: appointmentInfo.branch_name ?? null,
      branch_address: appointmentInfo.branch_address ?? null,
      branch_city: appointmentInfo.branch_city ?? null,
      branch_phone_number: appointmentInfo.branch_phone_number ?? null,
      branch_google_maps_url: appointmentInfo.branch_google_maps_url ?? null,
    };

    // 2. Map client data from appointment columns to client object
    enriched.client = {
      id: appointmentInfo.client_id,
      full_name: appointmentInfo.client_name || "عميل",
      phone_number: appointmentInfo.client_phone,
    };

    // 3. Map staff data from the view (no extra queries)
    if (appointmentInfo.staff_id || appointmentInfo.staff_name) {
      enriched.staff = {
        id: appointmentInfo.staff_id ?? null,
        full_name: appointmentInfo.staff_name || "موظف",
        user_id: appointmentInfo.staff_user_id ?? null,
        phone_number: appointmentInfo.staff_phone ?? null,
      };
    } else {
      enriched.staff = null;
    }

    // 4. Parse appointment services from view (supports multiple services)
    enriched.services = parseServices(appointmentInfo.services);

    console.log("[AppointmentService] Enriched appointment:", {
      id: enriched.id,
      client_name: enriched.client?.full_name,
      staff_name: enriched.staff?.full_name,
    });

    return enriched;
  }
}
