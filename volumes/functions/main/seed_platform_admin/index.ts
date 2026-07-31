import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const handler = async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    if (!supabaseUrl || !supabaseServiceKey) {
      throw new Error("Missing Supabase configuration");
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false },
    });

    const phone = "+966565044903";
    const email = "966565044903@gmail.com";
    const password = "admin123"; // CHANGE AFTER FIRST LOGIN

    // Check if admin already exists
    const { data: existingUser } = await supabase.auth.admin.getUserByEmail(email);

    if (existingUser) {
      return new Response(
        JSON.stringify({
          success: false,
          message: "Platform admin already exists",
          user_id: existingUser.user.id,
        }),
        {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // Create platform admin
    const { data: createdUser, error: createError } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      phone,
      phone_confirm: true,
      user_metadata: {
        phone_number: phone,
        role: "platform_admin",
      },
      app_metadata: {
        role: "platform_admin",
        provider: "phone",
        providers: ["phone"],
      },
    });

    if (createError) {
      throw createError;
    }

    const userId = createdUser.user.id;

    // Create public.users record
    await supabase.from("users").insert({
      id: userId,
      email,
      phone,
      is_active: true,
      email_verified: true,
    });

    // Create profile
    await supabase.from("profiles").insert({
      user_id: userId,
      full_name: "Platform Admin",
      preferred_language: "ar",
      theme_mode: "light",
      notifications_enabled: true,
    });

    return new Response(
      JSON.stringify({
        success: true,
        message: "Platform admin created successfully",
        user_id: userId,
        email,
        phone,
        password: password,
        warning: "⚠️ CHANGE PASSWORD AFTER FIRST LOGIN!",
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    console.error("Error:", error);
    return new Response(
      JSON.stringify({
        success: false,
        error: error.message,
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
};

if (import.meta.main) {
  serve(handler)
}

export default handler
