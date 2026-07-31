import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
);

const handler = async (req) => {
  try {
    const { phone } = await req.json();

    if (!phone) {
      return new Response(JSON.stringify({ error: "Phone is required" }), { status: 400 });
    }

    const { data: usersList } = await supabase.auth.admin.listUsers({
      perPage: 100,
    });
    const match = usersList?.users.find((u: any) => u.phone === phone);
    if (!match) {
      return new Response(JSON.stringify({ error: "User not found" }), { status: 404 });
    }

    const userId = match.id;

    // حذف المستخدم
    const { error: deleteError } = await supabase.auth.admin.deleteUser(userId);
    if (deleteError) {
      return new Response(JSON.stringify({ error: deleteError.message }), { status: 400 });
    }

    return new Response(JSON.stringify({ success: true, message: `User ${phone} deleted` }), { status: 200 });

  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message ?? "Unknown error" }), { status: 500 });
  }
};

if (import.meta.main) {
  serve(handler)
}

export default handler
