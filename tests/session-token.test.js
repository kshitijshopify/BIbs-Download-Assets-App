/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  GRACE_SECONDS,
  TokenError,
  normalizeShop,
  verifyCustomerSessionToken,
} from "../app/lib/download-assets/session-token.server.js";

const API_KEY = "client-id-123";
const SECRET = "test-secret";
const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
const NOW_S = NOW / 1000;

function sign(payload, { secret = SECRET, alg = "HS256" } = {}) {
  const header = Buffer.from(JSON.stringify({ alg, typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${signature}`;
}

function payload(overrides = {}) {
  return {
    dest: "bibs-test.myshopify.com",
    aud: API_KEY,
    iat: NOW_S - 30,
    nbf: NOW_S - 30,
    exp: NOW_S + 270,
    jti: "abc",
    ...overrides,
  };
}

const options = { apiKey: API_KEY, apiSecret: SECRET, now: NOW };

function assertTokenError(fn, code) {
  assert.throws(fn, (error) => error instanceof TokenError && error.code === code);
}

test("accepts a valid customer account session token", () => {
  const result = verifyCustomerSessionToken(sign(payload({ sub: "gid://shopify/Customer/1" })), options);
  assert.equal(result.shop, "bibs-test.myshopify.com");
  assert.equal(result.customerId, "gid://shopify/Customer/1");
});

test("customerId is null when the token has no sub claim", () => {
  assert.equal(verifyCustomerSessionToken(sign(payload()), options).customerId, null);
});

test("accepts a token that expired within the grace period", () => {
  const token = sign(payload({ exp: NOW_S - GRACE_SECONDS + 5 }));
  assert.equal(verifyCustomerSessionToken(token, options).shop, "bibs-test.myshopify.com");
});

test("rejects a token past the grace period as expired", () => {
  assertTokenError(() => verifyCustomerSessionToken(sign(payload({ exp: NOW_S - GRACE_SECONDS - 5 })), options), "expired");
});

test("rejects a token signed with another secret", () => {
  assertTokenError(() => verifyCustomerSessionToken(sign(payload(), { secret: "other" }), options), "invalid");
});

test("rejects a tampered payload", () => {
  const [header, , signature] = sign(payload()).split(".");
  const forged = Buffer.from(JSON.stringify(payload({ dest: "other.myshopify.com" }))).toString("base64url");
  assertTokenError(() => verifyCustomerSessionToken(`${header}.${forged}.${signature}`, options), "invalid");
});

test("rejects another app's token (audience)", () => {
  assertTokenError(() => verifyCustomerSessionToken(sign(payload({ aud: "someone-else" })), options), "invalid");
});

test("rejects a token that is not active yet", () => {
  assertTokenError(() => verifyCustomerSessionToken(sign(payload({ nbf: NOW_S + 120 })), options), "invalid");
});

test("rejects other algorithms, garbage and missing tokens", () => {
  assertTokenError(() => verifyCustomerSessionToken(sign(payload(), { alg: "none" }), options), "invalid");
  assertTokenError(() => verifyCustomerSessionToken("not-a-token", options), "invalid");
  assertTokenError(() => verifyCustomerSessionToken("a.b.c", options), "invalid");
  assertTokenError(() => verifyCustomerSessionToken(null, options), "invalid");
});

test("rejects a token without a myshopify.com shop", () => {
  assertTokenError(() => verifyCustomerSessionToken(sign(payload({ dest: "https://evil.example" })), options), "invalid");
});

test("fails loudly when the app secret is not configured", () => {
  assert.throws(() => verifyCustomerSessionToken(sign(payload()), { ...options, apiSecret: "" }), /SHOPIFY_API_SECRET/);
});

test("normalizeShop handles hosts and URLs", () => {
  assert.equal(normalizeShop("bibs-test.myshopify.com"), "bibs-test.myshopify.com");
  assert.equal(normalizeShop("https://BIBS-test.myshopify.com/"), "bibs-test.myshopify.com");
  assert.equal(normalizeShop("bibs.com"), null);
  assert.equal(normalizeShop(undefined), null);
});
