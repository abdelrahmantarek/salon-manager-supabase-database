import { SupabaseClient } from "jsr:@supabase/supabase-js@2";

export class ClientService {
  static getClientFromAppointment(record: any) {
    // Try to get name from the related client object first (if fetched with relations)
    // PostgREST returns table name as key, so check both 'clients' (plural) and 'client'
    const clientName =
      record.clients?.full_name ||
      record.client?.full_name ||
      record.client_name ||
      "عميل بدون اسم";
    const clientPhone =
      record.clients?.phone_number ||
      record.client?.phone_number ||
      record.client_phone;

    return {
      name: clientName,
      phone: clientPhone,
      id: record.client_id,
    };
  }
}

export class StaffService {
  static async getStaffFromAppointment(supabase: SupabaseClient, record: any) {
    let staffUserId: string | null = null;
    let staffName = "الموظفة";
    let staffPhone: string | null = null;

    // First, try to use the related staff object if it exists (from .select with relations)
    if (record.staff) {
      staffName = record.staff.full_name || staffName;
      staffUserId = record.staff.user_id;
      staffPhone = record.staff.phone_number || staffPhone;
      console.log(`[StaffService] Using related staff data: ${staffName}`);
    }

    if (!staffUserId && (record.staff_name || record.staff_phone)) {
      staffName = record.staff_name || staffName;
      staffPhone = record.staff_phone || staffPhone;
    }

    if (!staffUserId && record.staff_id) {
      // Fallback: fetch staff data if not included in the record
      console.log(`[StaffService] Fetching staff: ${record.staff_id}`);

      const { data: staff, error: staffErr } = await supabase
        .from("staff_full_info")
        .select("user_id, name, phone")
        .eq("staff_id", record.staff_id)
        .maybeSingle();

      if (staffErr) {
        console.error("[StaffService] Staff Fetch Error:", staffErr);
      }

      if (staff) {
        staffUserId = staff.user_id;
        staffName = staff.name || staffName;
        staffPhone = staff.phone || staffPhone;
      }
    }

    // Get phone from Auth if we have user_id and no phone yet
    if (staffUserId && !staffPhone) {
      const {
        data: { user },
        error: userErr,
      } = await supabase.auth.admin.getUserById(staffUserId);

      if (user && user.phone) {
        staffPhone = user.phone;
        console.log(`[StaffService] Staff Phone Found: ${staffPhone}`);
      } else {
        if (userErr) {
          console.error("[StaffService] Staff Auth Fetch Error:", userErr);
        } else {
          console.log("[StaffService] Staff User found but no phone number.");
        }
      }
    }

    return {
      userId: staffUserId,
      name: staffName,
      phone: staffPhone,
    };
  }
}

export class AdminService {
  static async getAdminsFromAppointment(supabase: SupabaseClient, record: any) {
    const adminUserIds: string[] = [];

    if (record.tenant_id) {
      console.log(
        `[AdminService] Fetching Admins for Tenant: ${record.tenant_id}`,
      );

      // Query 'staff' table for roles: owner, admin, manager
      const { data: admins, error: adminErr } = await supabase
        .from("staff")
        .select("user_id")
        .eq("tenant_id", record.tenant_id)
        .in("role", ["owner", "admin", "manager"]);

      if (adminErr) {
        console.error("[AdminService] Admin Fetch Error:", adminErr);
      }

      if (admins) {
        admins.forEach((a) => {
          if (a.user_id) adminUserIds.push(a.user_id);
        });
      }

      // Deduplicate
      return [...new Set(adminUserIds)];
    }

    return adminUserIds;
  }
}
