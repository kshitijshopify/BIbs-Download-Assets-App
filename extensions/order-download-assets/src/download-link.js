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

// Only a shortcut: when the order is not found, the link carries the order ID and the
// app reads the products itself (app/lib/download-assets/order-products.server.js).
const MAX_SCAN_PAGES = 2;

const LINE_ITEMS = `
        id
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

// 3. When the "id:" search finds nothing, walk the newest orders of the company and of
// each location (IDs only) and match the ID ourselves. The order is then read at its
// position: first: 1 after the cursor of the order before it.
const scanQuery = (root, idType) => `query Scan${root === "company" ? "Company" : "Location"}Orders($id: ${idType}!, $cursor: String) {
  ${root}(id: $id) {
    orders(first: 50, after: $cursor, reverse: true) {
      edges {
        cursor
        node {
          id
          name
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
}`;

const orderAtQuery = (root) => `query ${root === "company" ? "Company" : "Location"}OrderAt($id: ID!, $cursor: String, $after: String) {
  ${root}(id: $id) {
    orders(first: 1, after: $cursor, reverse: true) {
      nodes {${LINE_ITEMS}
      }
    }
  }
}`;

const SOURCES = {
  company: { scan: scanQuery("company", "ID"), at: orderAtQuery("company"), root: "company" },
  location: { scan: scanQuery("companyLocation", "ID"), at: orderAtQuery("companyLocation"), root: "companyLocation" },
};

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
 * Where a B2B order is visible to the customer: { companyId } or { locationId }.
 * Otherwise { searched } with the companies and locations that were searched.
 */
async function findCompanyOrder(searchQuery) {
  const data = await customerAccountQuery(FIND_COMPANY_ORDER_QUERY, { query: searchQuery });
  const contacts = (data.customer && data.customer.companyContacts && data.customer.companyContacts.nodes) || [];
  const sources = [];
  const seen = new Set();
  const add = (kind, id) => {
    if (id && !seen.has(id)) {
      seen.add(id);
      sources.push({ kind, id });
    }
  };

  for (const contact of contacts) {
    if (contact && contact.company && firstOrder(contact.company)) return { companyId: contact.company.id };
    add("company", contact && contact.company && contact.company.id);
    for (const location of (contact && contact.locations && contact.locations.nodes) || []) {
      if (location && firstOrder(location)) return { locationId: location.id };
      add("location", location && location.id);
    }
  }
  return {
    searched: {
      contacts: contacts.length,
      locations: sources.filter((source) => source.kind === "location").length,
      sources,
    },
  };
}

/**
 * Walks the newest orders of each company and location (up to MAX_SCAN_PAGES pages of
 * 50) looking for the order ID. Returns { source, cursor } (cursor of the order before
 * it, null if it is the newest), or { report } describing what was seen.
 */
async function scanForOrder(orderId, sources) {
  const report = [];
  for (const source of sources) {
    const config = SOURCES[source.kind];
    let cursor = null;
    let count = 0;
    const names = [];

    for (let page = 0; page < MAX_SCAN_PAGES; page++) {
      const data = await customerAccountQuery(config.scan, { id: source.id, cursor });
      const connection = data[config.root] && data[config.root].orders;
      if (!connection) break;

      let previous = cursor;
      for (const edge of connection.edges) {
        count++;
        if (names.length < 5) names.push(edge.node.name);
        if (edge.node.id === orderId) return { source, cursor: previous };
        previous = edge.cursor;
      }
      if (!connection.pageInfo.hasNextPage) break;
      cursor = connection.pageInfo.endCursor;
    }

    const id = String(source.id).split("/").pop();
    report.push(`${source.kind} ${id}: ${count} order(s)${names.length ? ` (newest: ${names.join(", ")})` : ""}`);
  }
  return { report };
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
    const { contacts, locations, sources } = found.searched;
    const scanned = await scanForOrder(orderId, sources);

    if (scanned.source) {
      const config = SOURCES[scanned.source.kind];
      console.info(
        `[order-download-assets] Order ${orderId} found in the ${scanned.source.kind}'s order list ` +
          `(the "id:" search did not match it).`,
      );
      result = await collectProducts(async (after) => {
        const data = await customerAccountQuery(config.at, { id: scanned.source.id, cursor: scanned.cursor, after });
        const order = firstOrder(data[config.root]);
        return order && order.id === orderId ? order : null;
      });
    } else {
      console.warn(
        `[order-download-assets] Order ${orderId} was not found: not the customer's own order, and not in ` +
          `${contacts} company contact(s) / ${locations} location(s). Order lists seen: ` +
          `${scanned.report.join("; ") || "none"}.`,
      );
    }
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
 * `p` (product IDs) is left out when they are not known; the app then reads the order's
 * products itself from `oid` (the numeric order ID), after checking the customer.
 * @param {string} baseUrl
 * @param {{ token: string, productIds?: string[], orderId?: string, orderName?: string, locale?: string }} options
 */
export function buildDownloadUrl(baseUrl, { token, productIds = [], orderId, orderName, locale }) {
  const url = new URL("/download", baseUrl);
  url.searchParams.set("t", token);
  const products = encodeProductIds(productIds);
  if (products) url.searchParams.set("p", products);
  const numericOrderId = /(\d+)$/.exec(String(orderId || ""));
  if (numericOrderId) url.searchParams.set("oid", numericOrderId[1]);
  if (orderName) url.searchParams.set("o", orderName);
  if (locale) url.searchParams.set("l", locale);
  return url.href;
}
