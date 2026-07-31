
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders } from "../_shared/cors.ts";
import { WhatsAppSender } from "../_shared/whatsapp.ts";
import { FcmSender } from "../_shared/fcm.ts";

console.log("Hello from send_broadcast!");

const handler = async (req) => {
  // Handle CORS preflight requests
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const payload = await req.json();
    const authHeader = req.headers.get('Authorization') ?? req.headers.get('authorization');
    const tokenFromHeader = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7)
      : authHeader;
    const accessToken = (tokenFromHeader || payload?.access_token || '').trim();

    if (!accessToken) {
      console.error("Auth Error: Missing access token");
      return new Response("Unauthorized", { headers: corsHeaders, status: 401 });
    }

    // 1. Create client with Anon Key to validate the user session
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      {
        auth: { persistSession: false },
        global: {
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      }
    );

    // Get the User from the access token
    const {
      data: { user },
      error: userError
    } = await supabaseClient.auth.getUser(accessToken);

    if (userError || !user) {
      console.error("Auth Error:", userError);
      return new Response("Unauthorized", { headers: corsHeaders, status: 401 });
    }

    const { target, channel, title, message, targetId } = payload;

    console.log(`Sending broadcast to ${target} via ${channel}`);
    if (channel === "fcm") {
      console.log(`Title: ${title}, Message: ${message}`);
    } else {
      console.log(`Message: ${message}`);
    }

    // Validate Tenant
    const tenantId = user.app_metadata.tenant_id;
    if (!tenantId) {
      return new Response("No tenant ID found", { headers: corsHeaders, status: 400 });
    }

    // 2. Create Admin Client for Database Operations
    // We use Service Role Key here to bypass RLS if needed, or to ensure we can read all users for this tenant
    // Ideally we should use user context if RLS allows, but for "all_clients" typically system level access is easier
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    if (channel === "fcm") {
      const { data: profile, error: profileError } = await supabaseAdmin
        .from("profiles")
        .select("current_branch_id")
        .eq("user_id", user.id)
        .maybeSingle();

      if (profileError) {
        console.error("Profile Error:", profileError);
      }

      const branchId = profile?.current_branch_id;
      if (!branchId) {
        return new Response(
          JSON.stringify({ error: "missing_branch_id" }),
          {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
            status: 400,
          }
        );
      }

      const fcmSender = new FcmSender();
      if (!fcmSender.isConfigured()) {
        return new Response(
          JSON.stringify({ error: "fcm_not_configured" }),
          {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
            status: 400,
          }
        );
      }

      if (target === "specific_client") {
        return new Response(
          JSON.stringify({ error: "target_not_supported_for_fcm" }),
          {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
            status: 400,
          }
        );
      }

      const topic = target === "staff"
        ? `branch_${branchId}`
        : `tenant_${tenantId}`;

      const fcmResult = await fcmSender.sendToTopic(
        topic,
        title || "New Notification",
        message,
        {
          tenant_id: tenantId,
          branch_id: branchId,
          target,
        },
      );

      if (!fcmResult.ok) {
        return new Response(
          JSON.stringify({ error: fcmResult.error, details: fcmResult.body }),
          {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
            status: 400,
          }
        );
      }

      return new Response(
        JSON.stringify({
          success: true,
          message: "FCM broadcast sent",
          details: { target, channel, topic },
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
          status: 200,
        }
      );
    }

    if (channel !== "whatsapp") {
      return new Response(
        JSON.stringify({ error: "channel_not_supported" }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
          status: 400,
        }
      );
    }

    const waSender = new WhatsAppSender();
    if (!waSender.isConfigured()) {
      return new Response(
        JSON.stringify({ error: "whatsapp_not_configured" }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
          status: 400,
        }
      );
    }

    let recipients: { id: string; phone: string | null }[] = [];

    if (target === "all_clients") {
      const { data, error } = await supabaseAdmin
        .from("clients")
        .select("id, phone_number")
        .eq("tenant_id", tenantId)
        .eq("is_active", true);

      if (error) {
        console.error("DB Error clients:", error);
      } else if (data) {
        recipients = data.map((row) => ({
          id: row.id,
          phone: row.phone_number,
        }));
      }
    } else if (target === "staff") {
      const { data, error } = await supabaseAdmin
        .from("staff_full_info")
        .select("staff_id, phone")
        .eq("tenant_id", tenantId)
        .eq("is_active", true);

      if (error) {
        console.error("DB Error staff:", error);
      } else if (data) {
        recipients = data.map((row) => ({
          id: row.staff_id ?? "",
          phone: row.phone,
        }));
      }
    } else if (target === "specific_client" && targetId) {
      const { data, error } = await supabaseAdmin
        .from("clients")
        .select("id, phone_number")
        .eq("tenant_id", tenantId)
        .eq("id", targetId)
        .maybeSingle();

      if (error) {
        console.error("DB Error client:", error);
      } else if (data) {
        recipients = [
          {
            id: data.id,
            phone: data.phone_number,
          },
        ];
      }
    }

    if (target !== "specific_client") {
      const seenPhones = new Set<string>();
      recipients = recipients.filter((recipient) => {
        if (!recipient.phone) return true;
        const normalizedPhone = recipient.phone.replace(/[^\d+]/g, "");
        if (seenPhones.has(normalizedPhone)) return false;
        seenPhones.add(normalizedPhone);
        return true;
      });
    }

    let sent = 0;
    let failed = 0;

    const delayMs = 5000;

    for (const recipient of recipients) {
      if (!recipient.phone) {
        failed += 1;
        continue;
      }

      const waRes = await waSender.sendMessage(recipient.phone, message);
      if (waRes.ok) {
        sent += 1;
      } else {
        failed += 1;
      }

      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: `Broadcast delivered to ${sent} recipients via ${channel}`,
        details: {
          target,
          channel,
          recipient_count: recipients.length,
          sent_count: sent,
          failed_count: failed,
        },
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200,
      }
    );

  } catch (error) {
    console.error("Error processing broadcast:", error);
    return new Response(
      JSON.stringify({ error: error.message }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 400,
      }
    );
  }
};

if (import.meta.main) {
  serve(handler)
}

export default handler
