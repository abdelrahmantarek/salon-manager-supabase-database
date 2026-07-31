const otp = "1234";
const salt = crypto.randomUUID();
const payload = new TextEncoder().encode(`${otp}:${salt}`);
const digest = await crypto.subtle.digest("SHA-256", payload);
const hash = Array.from(new Uint8Array(digest))
  .map((b) => b.toString(16).padStart(2, "0"))
  .join("");

console.log(JSON.stringify({ otp, salt, hash }));
