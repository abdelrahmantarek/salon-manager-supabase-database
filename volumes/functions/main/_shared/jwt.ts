import { create, getNumericDate } from "https://deno.land/x/djwt@v2.8/mod.ts";
import { sql } from "./database.ts";

export async function createSession(
  supabase: any,
  userId: string,
  phone: string,
  userEmail?: string,
  tenantId?: string | null,
  roleType: string = "authenticated",
) {
  const jwtSecret = Deno.env.get("JWT_SECRET");
  if (!jwtSecret) throw new Error("Missing JWT_SECRET");

  // 1. Fetch Email if missing
  if (!userEmail) {
    const { data: u } = await supabase.auth.admin.getUserById(userId);
    userEmail = u?.user?.email;
  }

  // 2. Fetch Tenant ID if missing (Auto-discovery)
  if (!tenantId) {
    // A. Check Staff
    const { data: staffMatch } = await supabase
      .from("staff")
      .select("tenant_id")
      .eq("user_id", userId)
      .eq("is_active", true)
      .maybeSingle();

    if (staffMatch) {
      tenantId = staffMatch.tenant_id;
      roleType = "staff";
    } else {
      // B. Check Owner
      const { data: tenantData } = await supabase
        .from("tenants")
        .select("id")
        .eq("owner_id", userId)
        .maybeSingle();

      if (tenantData) {
        tenantId = tenantData.id;
        roleType = "owner";
      }
    }
  }

  // 3. Prepare Payload
  const jwtPayload = {
    aud: "authenticated",
    exp: getNumericDate(60 * 60 * 24 * 60), // 60 days
    sub: userId,
    email: userEmail,
    role: "authenticated",
    app_metadata: {
      provider: "custom_otp",
      providers: ["custom_otp"],
      tenant_id: tenantId,
      role_type: roleType,
      role: roleType,
    },
    user_metadata: {
      phone_number: phone,
    },
    session_id: crypto.randomUUID(), // Will match auth.sessions.id
  };

  // 4. Create Session in DB (Native Auth Compatibility)
  const sessionId = jwtPayload.session_id;
  const refreshToken = crypto.randomUUID() + crypto.randomUUID(); // Simple long string
  const refreshTokenId = crypto.randomUUID(); // ID for the table

  try {
    // Insert Session
    await sql`
      INSERT INTO auth.sessions (id, user_id, created_at, updated_at, factor_id, aal, not_after)
      VALUES (
        ${sessionId}, 
        ${userId}, 
        now(), 
        now(), 
        null, 
        'aal1', 
        now() + interval '60 days'
      )
    `;

    // Insert Refresh Token
    await sql`
      INSERT INTO auth.refresh_tokens (
        instance_id, 
        token, 
        user_id, 
        revoked, 
        created_at, 
        updated_at, 
        session_id
      )
      VALUES (
        '00000000-0000-0000-0000-000000000000', 
        ${refreshToken}, 
        ${userId}, 
        false, 
        now(), 
        now(), 
        ${sessionId}
      )
    `;
  } catch (e) {
    console.error("Session creation failed", e);
    throw e;
  }


  // 5. Sign Token
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(jwtSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );

  const accessToken = await create(
    { alg: "HS256", type: "JWT" },
    jwtPayload,
    cryptoKey,
  );

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: 60 * 60 * 24 * 60,
    user: {
      id: userId,
      aud: "authenticated",
      role: "authenticated",
      email: userEmail,
      app_metadata: jwtPayload.app_metadata,
      user_metadata: jwtPayload.user_metadata,
    },
  };
}
