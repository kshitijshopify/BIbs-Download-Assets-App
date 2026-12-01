/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { MAX_PRODUCTS, decodeProductIds, encodeProductIds } from "../app/lib/download-assets/product-ids.js";
import {
  MAX_PRODUCTS as EXTENSION_MAX_PRODUCTS,
  buildDownloadUrl,
  encodeProductIds as extensionEncode,
  productIdsFromLines,
} from "../extensions/order-download-assets/src/download-link.js";

test("product IDs from the order page lines: unique, in order, deleted products skipped", () => {
  const line = (id) => ({ merchandise: { type: "variant", id: "gid://shopify/ProductVariant/1", product: id ? { id } : undefined } });
  assert.deepEqual(
    productIdsFromLines([
      line("gid://shopify/Product/2"),
      line(null),
      line("gid://shopify/Product/1"),
      line("gid://shopify/Product/2"),
      null,
      {},
    ]),
    ["gid://shopify/Product/2", "gid://shopify/Product/1"],
  );
  assert.deepEqual(productIdsFromLines(undefined), []);

  const many = Array.from({ length: MAX_PRODUCTS + 5 }, (_, i) => line(`gid://shopify/Product/${i + 1}`));
  assert.equal(productIdsFromLines(many).length, MAX_PRODUCTS);
});

const GIDS = [
  "gid://shopify/Product/8012345678901",
  "gid://shopify/Product/1",
  "gid://shopify/Product/9999999999999999",
];

test("product IDs round-trip through the link", () => {
  assert.deepEqual(decodeProductIds(encodeProductIds(GIDS)), GIDS);
});

test("the extension encodes product IDs exactly like the app", () => {
  assert.equal(extensionEncode(GIDS), encodeProductIds(GIDS));
  assert.equal(EXTENSION_MAX_PRODUCTS, MAX_PRODUCTS);
});

test("encoding skips anything that is not a product GID", () => {
  assert.equal(encodeProductIds(["gid://shopify/ProductVariant/5", null, "abc", "gid://shopify/Product/35"]), "z");
});

test("decoding skips invalid parts and duplicates", () => {
  assert.deepEqual(decodeProductIds("z..Z.0.z.!!.10"), ["gid://shopify/Product/35", "gid://shopify/Product/36"]);
  assert.deepEqual(decodeProductIds(""), []);
  assert.deepEqual(decodeProductIds(null), []);
});

test("decoding stops at MAX_PRODUCTS", () => {
  const many = Array.from({ length: MAX_PRODUCTS + 20 }, (_, i) => `gid://shopify/Product/${i + 1}`);
  assert.equal(decodeProductIds(encodeProductIds(many)).length, MAX_PRODUCTS);
});

test("buildDownloadUrl puts token, products, order and language in the link", () => {
  const href = buildDownloadUrl("https://app.example.com", {
    token: "a.b.c",
    productIds: GIDS,
    orderName: "#1001",
    locale: "da",
  });
  const url = new URL(href);
  assert.equal(url.origin + url.pathname, "https://app.example.com/download");
  assert.equal(url.searchParams.get("t"), "a.b.c");
  assert.equal(url.searchParams.get("o"), "#1001");
  assert.equal(url.searchParams.get("l"), "da");
  assert.deepEqual(decodeProductIds(url.searchParams.get("p")), GIDS);
});

test("without product IDs the link carries only the order ID (the app reads the products)", () => {
  const url = new URL(
    buildDownloadUrl("https://app.example.com", { token: "a.b.c", productIds: [], orderId: "gid://shopify/Order/8825636585806" }),
  );
  assert.equal(url.searchParams.get("p"), null);
  assert.equal(url.searchParams.get("oid"), "8825636585806");
  assert.equal(url.searchParams.get("o"), null);
});

test("a large order still makes a link well under server URL limits", () => {
  const gids = Array.from({ length: MAX_PRODUCTS }, (_, i) => `gid://shopify/Product/${8_000_000_000_000 + i * 7919}`);
  const href = buildDownloadUrl("https://app.example.com", { token: "x".repeat(800), productIds: gids, orderName: "#1" });
  assert.ok(href.length < 8000, `link is ${href.length} characters`);
});
