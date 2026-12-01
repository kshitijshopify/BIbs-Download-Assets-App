/* global BigInt */

/**
 * Product IDs travel in the download link as base-36 numbers joined by dots, which keeps
 * the link short for large orders: gid://shopify/Product/8012345678901 → "2g0ky5x1ad".
 *
 * The extension (extensions/order-download-assets/src/download-link.js) has its own copy
 * of encodeProductIds, because extension code is bundled separately.
 */
export const MAX_PRODUCTS = 500;

const PRODUCT_GID = /^gid:\/\/shopify\/Product\/(\d+)$/;

export function encodeProductIds(gids) {
  const parts = [];
  for (const gid of gids) {
    const match = PRODUCT_GID.exec(String(gid || ""));
    if (match) parts.push(BigInt(match[1]).toString(36));
  }
  return parts.join(".");
}

/** Unique product GIDs in link order; invalid parts are skipped, at most MAX_PRODUCTS. */
export function decodeProductIds(value) {
  const gids = [];
  const seen = new Set();
  for (const part of String(value || "").split(".")) {
    if (!/^[0-9a-z]{1,13}$/.test(part)) continue;
    let id = 0n;
    for (const char of part) id = id * 36n + BigInt(parseInt(char, 36));
    if (id <= 0n) continue;
    const gid = `gid://shopify/Product/${id}`;
    if (seen.has(gid)) continue;
    seen.add(gid);
    gids.push(gid);
    if (gids.length >= MAX_PRODUCTS) break;
  }
  return gids;
}
