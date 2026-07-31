import postgres from "https://deno.land/x/postgresjs@v3.3.3/mod.js";

const databaseUrl = Deno.env.get("SUPABASE_DB_URL");

if (!databaseUrl) {
  throw new Error("SUPABASE_DB_URL is not set");
}

// Create a singleton connection pool
export const sql = postgres(databaseUrl, {
  prepare: false, // supabase doesn't support prepared statements in transaction mode usually
  max: 5,
});
