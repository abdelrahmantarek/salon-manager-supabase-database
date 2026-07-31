import { create, getNumericDate } from "https://deno.land/x/djwt@v2.8/mod.ts";

const jwtSecret = Deno.env.get("JWT_SECRET") ?? "replace-with-local-jwt-secret";
const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "replace-with-local-anon-key";
// Try calling GoTrue directly on mapped port 2121 (Kong) -> /auth/v1
// Or directly to GoTrue container if we were inside docker network, but we are on host.
// GoTrue exposes 9999? No, checking docker ps...
// supabase-auth (GoTrue) does NOT expose ports to host in docker-compose.yml?
// Wait, checking docker-compose.yml...
// auth service: "GOTRUE_API_PORT: 9999". Ports: none exposed to host!
// So we must go through Kong at port 2121.

const kvUrl = "http://kong:8000/auth/v1/user";
const userId = Deno.env.get("TEST_USER_ID") ?? "00000000-0000-0000-0000-000000000000";
const phone = Deno.env.get("TEST_PHONE") ?? "+10000000000";
const email = Deno.env.get("TEST_EMAIL") ?? "test@example.com";

async function mintToken() {
  const payload = {
    aud: "authenticated",
    exp: getNumericDate(60 * 60),
    sub: userId,
    email: email,
    role: "authenticated",
    app_metadata: {
      provider: "custom_otp",
      providers: ["custom_otp"],
      tenant_id: "some_tenant",
      role_type: "owner",
      role: "owner",
    },
    user_metadata: {
      phone_number: phone,
    },
  };

  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(jwtSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );

  const token = await create(
    { alg: "HS256", type: "JWT" },
    payload,
    cryptoKey,
  );

  console.log("Generated Token:", token);
  return token;
}

async function testToken(token: string) {
  console.log(`Testing token against ${kvUrl}...`);

  try {
    const response = await fetch(kvUrl, {
      headers: {
        "Authorization": `Bearer ${token}`,
        "apikey": anonKey
      }
    });

    console.log("Response Status:", response.status);
    const text = await response.text();
    console.log("Response Body:", text);
  } catch (e) {
    console.error("Fetch error:", e);
  }
}

const token = await mintToken();
await testToken(token);
