import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Verifies the customer account session token that the order action extension puts
 * in the download link (see extensions/order-download-assets).
 *
 * The token is a JWT signed with the app's client secret (HS256). It is only valid for
 * five minutes, and the extension refreshes the link every minute, so a token can be
 * up to a minute old when the customer clicks. GRACE_SECONDS covers that plus clock skew.
 */
export const GRACE_SECONDS = 5 * 60;
const CLOCK_TOLERANCE_SECONDS = 10;

export class TokenError extends Error {
  /** @param {"invalid" | "expired"} code */
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

function decodePart(part) {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new TokenError("invalid", "Malformed token");
  }
}

/**
 * @param {string | null} token
 * @param {{ apiKey: string, apiSecret: string, now?: number, graceSeconds?: number }} options
 * @returns {{ shop: string, customerId: string | null, payload: object }}
 */
export function verifyCustomerSessionToken(token, options) {
  const { apiKey, apiSecret, now = Date.now(), graceSeconds = GRACE_SECONDS } = options;
  if (!apiSecret) throw new Error("SHOPIFY_API_SECRET is not set");
  if (typeof token !== "string" || !token) throw new TokenError("invalid", "Missing token");

  const parts = token.split(".");
  if (parts.length !== 3) throw new TokenError("invalid", "Malformed token");
  const [headerPart, payloadPart, signaturePart] = parts;

  const header = decodePart(headerPart);
  if (header.alg !== "HS256") throw new TokenError("invalid", "Unexpected algorithm");

  const expected = createHmac("sha256", apiSecret).update(`${headerPart}.${payloadPart}`).digest();
  let signature;
  try {
    signature = Buffer.from(signaturePart, "base64url");
  } catch {
    throw new TokenError("invalid", "Malformed signature");
  }
  if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) {
    throw new TokenError("invalid", "Bad signature");
  }

  const payload = decodePart(payloadPart);
  const seconds = Math.floor(now / 1000);

  if (apiKey && payload.aud !== apiKey) throw new TokenError("invalid", "Wrong audience");
  if (typeof payload.nbf === "number" && payload.nbf > seconds + CLOCK_TOLERANCE_SECONDS) {
    throw new TokenError("invalid", "Token not active yet");
  }
  if (typeof payload.exp !== "number") throw new TokenError("invalid", "Token has no expiry");
  if (payload.exp + graceSeconds < seconds) throw new TokenError("expired", "Token expired");

  const shop = normalizeShop(payload.dest);
  if (!shop) throw new TokenError("invalid", "Token has no shop");

  return { shop, customerId: typeof payload.sub === "string" ? payload.sub : null, payload };
}

/** "store.myshopify.com" or "https://store.myshopify.com/" → "store.myshopify.com"; anything else → null. */
export function normalizeShop(dest) {
  if (typeof dest !== "string") return null;
  const host = dest.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
  return /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(host) ? host : null;
}
