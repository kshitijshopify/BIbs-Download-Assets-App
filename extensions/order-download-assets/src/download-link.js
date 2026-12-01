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
const MAX_PAGES = 50;
const CUSTOMER_ACCOUNT_API = "shopify://customer-account/api/2026-10/graphql.json";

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

// 1. Orders the customer placed themselves.
const OWN_ORDER_QUERY = `query OwnOrderProducts($id: ID!, $after: String) {
  order(id: $id) {${LINE_ITEMS}
  }
}`;

// 2. B2B: order(id:) returns null for an order another contact or staff placed for the
// company. Look for it in the companies and company locations of the customer's
// contacts. A main contact sees every company order without a role at a location,
// so the company is checked as well as the locations.
const FIND_COMPANY_ORDER_QUERY = `query FindCompanyOrder($query: String!) {
  customer {
    companyContacts(first: 10) {
      nodes {
        company {
          id
          orders(first: 1, query: $query) {
            nodes {
              id
            }
          }
        }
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

const COMPANY_ORDER_QUERY = `query CompanyOrderProducts($companyId: ID!, $query: String!, $after: String) {
  company(id: $companyId) {
    orders(first: 1, query: $query) {
      nodes {${LINE_ITEMS}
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
  // Typically "access denied" when a scope (customer_read_orders, customer_read_customers,
  // customer_read_companies) or protected customer data access is missing on the store.
  if (body.errors && body.errors.length) {
    throw new Error(`Customer Account API: ${body.errors.map((error) => error.message).join("; ")}`);
  }
  return body.data || {};
}

/**
 * Reads all line-item pages of one order. `loadPage(after)` returns the order (name and
 * lineItems) or null. Returns null when there is no order.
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

const firstOrder = (connection) => (connection && connection.orders && connection.orders.nodes[0]) || null;

/**
 * Where a B2B order is visible to the customer: { companyId } or { locationId }, or null.
 * Also returns what was searched, for the console message when nothing is found.
 */
async function findCompanyOrder(searchQuery) {
  const data = await customerAccountQuery(FIND_COMPANY_ORDER_QUERY, { query: searchQuery });
  const contacts = (data.customer && data.customer.companyContacts && data.customer.companyContacts.nodes) || [];
  let locations = 0;

  for (const contact of contacts) {
    if (contact && contact.company && firstOrder(contact.company)) return { companyId: contact.company.id };
    for (const location of (contact && contact.locations && contact.locations.nodes) || []) {
      locations++;
      if (location && firstOrder(location)) return { locationId: location.id };
    }
  }
  return { searched: { contacts: contacts.length, locations } };
}

/**
 * The order name and its unique product IDs (line items of deleted products have none),
 * from the Customer Account API, so Shopify's own permissions apply: the customer's own
 * orders, and B2B orders of their company or company locations.
 * @param {string} orderId
 * @returns {Promise<{ name: string, productIds: string[] }>}
 */
export async function loadOrderProducts(orderId) {
  const own = await collectProducts(async (after) => {
    const data = await customerAccountQuery(OWN_ORDER_QUERY, { id: orderId, after });
    return data.order || null;
  });
  if (own) return own;

  const searchQuery = `id:${String(orderId).split("/").pop()}`;
  const found = await findCompanyOrder(searchQuery);

  let result = null;
  if (found.companyId) {
    result = await collectProducts(async (after) => {
      const data = await customerAccountQuery(COMPANY_ORDER_QUERY, { companyId: found.companyId, query: searchQuery, after });
      return firstOrder(data.company);
    });
  } else if (found.locationId) {
    result = await collectProducts(async (after) => {
      const data = await customerAccountQuery(LOCATION_ORDER_QUERY, { locationId: found.locationId, query: searchQuery, after });
      return firstOrder(data.companyLocation);
    });
  } else {
    const { contacts, locations } = found.searched;
    console.warn(
      `[order-download-assets] Order ${orderId} was not found: not the customer's own order, and not in ` +
        `${contacts} company contact(s) / ${locations} location(s).`,
    );
  }
  return result || { name: "", productIds: [] };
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
