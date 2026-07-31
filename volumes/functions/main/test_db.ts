import { sql } from "./_shared/database.ts";

async function testConnection() {
  try {
    const result = await sql`select now() as time`;
    console.log("DB Connection Success:", result);
  } catch (e) {
    console.error("DB Connection Failed:", e);
  } finally {
    Deno.exit(0);
  }
}

testConnection();
