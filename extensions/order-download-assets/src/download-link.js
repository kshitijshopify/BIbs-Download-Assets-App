/* global BigInt, process */

/**
 * Builds the link of the "Download images & files" order action:
 *
 *   <APP_URL>/download?t=<session token>&p=<product ids>&o=<order name>&l=<language>
 *
 * The app's /download page (app/routes/download) checks the token, loads the products
 * and builds the ZIP in the customer's browser.
 */

const CUSTOMER_ACCOUNT_API_VERSION = "2026-10";
// Keep in sync with MAX_PRODUCTS in app/lib/download-assets/product-ids.js.
export const MAX_PRODUCTS = 500;
const MAX_PAGES = 50;

const ORDER_QUERY = `query OrderProducts($id: ID!, $after: String) {
  order(id: $id) {
    name
    lineItems(first: 100, after: $after) {
      nodes {
        productId
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
}`;

/**
 * The app URL, set by Shopify CLI at build time: the dev tunnel during `shopify app dev`,
 * and APP_URL from the environment (or the app's .env file) during `shopify app deploy`.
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
 * The order name and its unique product IDs (line items of deleted products have none),
 * from the Customer Account API, so B2B permissions are Shopify's own.
 * @param {string} orderId
 * @returns {Promise<{ name: string, productIds: string[] }>}
 */
export async function loadOrderProducts(orderId) {
  const productIds = [];
  const seen = new Set();
  let name = "";
  let after = null;

  for (let page = 0; page < MAX_PAGES; page++) {
    const response = await fetch(`shopify://customer-account/api/${CUSTOMER_ACCOUNT_API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: ORDER_QUERY, variables: { id: orderId, after } }),
    });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(`Customer Account API answered ${response.status}: ${text.slice(0, 300)}`);
    }
    const { data, errors } = body;
    // Typically "access denied" when the app has no protected customer data access, or
    // the customer_read_orders scope has not been granted yet.
    if (errors && errors.length) {
      throw new Error(`Customer Account API: ${errors.map((error) => error.message).join("; ")}`);
    }

    const order = data && data.order;
    if (!order) {
      if (page === 0) console.warn(`[order-download-assets] The Customer Account API returned no order for ${orderId}.`);
      break;
    }
    name = order.name || name;

    for (const node of order.lineItems.nodes) {
      if (node && node.productId && !seen.has(node.productId)) {
        seen.add(node.productId);
        productIds.push(node.productId);
      }
    }

    const pageInfo = order.lineItems.pageInfo;
    if (!pageInfo.hasNextPage || productIds.length >= MAX_PRODUCTS) break;
    after = pageInfo.endCursor;
  }

  return { name, productIds: productIds.slice(0, MAX_PRODUCTS) };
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
