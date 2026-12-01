/* global BigInt, process */

/**
 * Builds the link of the "Download images & files" order action:
 *
 *   <APP_URL>/download?t=<session token>&p=<product ids>&o=<order name>&l=<language>
 *
 * The app's /download page (app/routes/download) checks the token, loads the products
 * and builds the ZIP in the customer's browser.
 */

const CUSTOMER_ACCOUNT_API = "shopify://customer-account/api/2026-10/graphql.json";
// Keep in sync with MAX_PRODUCTS in app/lib/download-assets/product-ids.js.
export const MAX_PRODUCTS = 500;
const MAX_PAGES = 50;

const LINE_ITEMS = `
    name
    lineItems(first: 100, after: $after) {
      nodes {
        productId
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }`;

// Orders the customer placed themselves.
const ORDER_QUERY = `query OrderProducts($id: ID!, $after: String) {
  order(id: $id) {${LINE_ITEMS}
  }
}`;

// B2B: `order(id:)` returns null for an order another contact (or staff) placed for the
// company location, although the customer may see it. Those orders are found through
// the locations of the customer's company contacts.
const ORDER_LOCATION_QUERY = `query OrderLocation($query: String!) {
  customer {
    companyContacts(first: 5) {
      nodes {
        locations(first: 50) {
          nodes {
            id
            orders(first: 1, query: $query) {
              nodes {
                id
              }
            }
          }
        }
      }
    }
  }
}`;

const LOCATION_ORDER_QUERY = `query LocationOrderProducts($locationId: ID!, $query: String!, $after: String) {
  companyLocation(id: $locationId) {
    orders(first: 1, query: $query) {
      nodes {${LINE_ITEMS}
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

async function customerAccountQuery(query, variables) {
  const response = await fetch(CUSTOMER_ACCOUNT_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`Customer Account API answered ${response.status}: ${text.slice(0, 300)}`);
  }
  // Typically "access denied" when the app has no protected customer data access, or a
  // scope (customer_read_orders, customer_read_customers, customer_read_companies) has
  // not been granted on the store yet.
  if (body.errors && body.errors.length) {
    throw new Error(`Customer Account API: ${body.errors.map((error) => error.message).join("; ")}`);
  }
  return body.data || {};
}

/**
 * Reads all line-item pages of one order. `loadPage(after)` returns the order (with
 * name and lineItems) or null.
 * @returns {Promise<{ name: string, productIds: string[] } | null>} null when there is no order
 */
async function collectProducts(loadPage) {
  const productIds = [];
  const seen = new Set();
  let name = "";
  let after = null;

  for (let page = 0; page < MAX_PAGES; page++) {
    const order = await loadPage(after);
    if (!order) {
      if (page === 0) return null;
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

/** The company location (visible to the customer) that has this order, or null. */
async function findOrderLocation(searchQuery) {
  const data = await customerAccountQuery(ORDER_LOCATION_QUERY, { query: searchQuery });
  const contacts = (data.customer && data.customer.companyContacts && data.customer.companyContacts.nodes) || [];
  for (const contact of contacts) {
    for (const location of (contact && contact.locations && contact.locations.nodes) || []) {
      if (location && location.orders && location.orders.nodes.length > 0) return location.id;
    }
  }
  return null;
}

/**
 * The order name and its unique product IDs (line items of deleted products have none),
 * from the Customer Account API, so Shopify's own B2B permissions apply.
 * @param {string} orderId
 * @returns {Promise<{ name: string, productIds: string[] }>}
 */
export async function loadOrderProducts(orderId) {
  const own = await collectProducts(async (after) => {
    const data = await customerAccountQuery(ORDER_QUERY, { id: orderId, after });
    return data.order || null;
  });
  if (own) return own;

  // B2B order placed for one of the customer's company locations.
  const numericId = String(orderId).split("/").pop();
  const searchQuery = `id:${numericId}`;
  const locationId = await findOrderLocation(searchQuery);
  if (!locationId) {
    console.warn(`[order-download-assets] Order ${orderId} was not found for this customer or their company locations.`);
    return { name: "", productIds: [] };
  }

  const viaLocation = await collectProducts(async (after) => {
    const data = await customerAccountQuery(LOCATION_ORDER_QUERY, { locationId, query: searchQuery, after });
    const orders = data.companyLocation && data.companyLocation.orders && data.companyLocation.orders.nodes;
    return (orders && orders[0]) || null;
  });
  return viaLocation || { name: "", productIds: [] };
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
