const encoder = new TextEncoder();

const toBase64Url = (buffer: ArrayBuffer) => {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

const hmacSha256 = async (secret: string, message: string) => {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return toBase64Url(signature);
};

export const generateInvoiceToken = async (appointmentId: string) => {
  const secret = Deno.env.get("INVOICE_TOKEN_SECRET");
  if (!secret) {
    throw new Error("missing_invoice_secret");
  }
  return await hmacSha256(secret, appointmentId);
};

export const verifyInvoiceToken = async (
  appointmentId: string,
  token: string,
) => {
  const expected = await generateInvoiceToken(appointmentId);
  return expected === token;
};
