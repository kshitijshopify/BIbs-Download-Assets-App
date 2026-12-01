/* global BigInt, process */

/**
 * Builds the link of the "Download images & files" button on the order page:
 *
 *   <APP_URL>/download?t=<session token>&p=<product ids>&o=<order name>&l=<language>
 *
 * The app's /download page (app/routes/download) checks the token, loads the products
 * and builds the ZIP in the customer's browser.
 */

// Keep in sync with MAX_PRODUCTS in app/lib/download-assets/product-ids.js.
export const MAX_PRODUCTS = 500;

/**
 * The app URL, set by Shopify CLI at build time: the dev tunnel during `shopify app dev`,
 * and APP_URL from the environment during `npm run deploy` (scripts/deploy.mjs).
 */
export function appUrl() {
  let value = "";
  try {
    // @ts-ignore -- replaced with a string by Shopify CLI when the extension is built
    value = process.env.APP_URL || "";
  } catch {
    value = "";
  }
  return String(value).replace(/\/+$/, "");
}

/**
 * Unique product IDs of the order lines the order page shows (shopify.lines), in order.
 * Lines of deleted products have no product and are skipped.
 * @param {Array<{ merchandise?: { product?: { id?: string } } }>} lines
 * @returns {string[]}
 */
export function productIdsFromLines(lines) {
  const ids = [];
  const seen = new Set();
  for (const line of lines || []) {
    const id = line && line.merchandise && line.merchandise.product && line.merchandise.product.id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= MAX_PRODUCTS) break;
  }
  return ids;
}

/** gid://shopify/Product/8012345678901 → "2g0ky5x1ad", joined by dots (see product-ids.js). */
export function encodeProductIds(gids) {
  const parts = [];
  for (const gid of gids) {
    const match = /^gid:\/\/shopify\/Product\/(\d+)$/.exec(String(gid || ""));
    if (match) parts.push(BigInt(match[1]).toString(36));
  }
  return parts.join(".");
}

/**
 * @param {string} baseUrl
 * @param {{ token: string, productIds: string[], orderName: string, locale?: string }} options
 */
export function buildDownloadUrl(baseUrl, { token, productIds, orderName, locale }) {
  const url = new URL("/download", baseUrl);
  url.searchParams.set("t", token);
  url.searchParams.set("p", encodeProductIds(productIds));
  if (orderName) url.searchParams.set("o", orderName);
  if (locale) url.searchParams.set("l", locale);
  return url.href;
}
