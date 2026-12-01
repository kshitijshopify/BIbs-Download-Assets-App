/**
 * Products of an order, read with the Admin API, for download links that carry only the
 * order ID: B2B orders that the customer account extension could not read through the
 * Customer Account API (orders another contact or staff placed for the company).
 *
 * The customer from the session token (`sub`) must be allowed to see the order:
 * - it is their own order, or
 * - it was placed for a company they are a contact of.
 *
 * Scopes: read_orders (orders of the last 60 days; older ones also need read_all_orders,
 * which Shopify has to approve for Partner apps), read_customers, read_companies.
 */

export class OrderAccessError extends Error {
  /** @param {"no_customer" | "order_not_found" | "not_allowed"} code */
  constructor(code, message) {
    super(message || code);
    this.name = "OrderAccessError";
    this.code = code;
  }
}

const ORDER_QUERY = `#graphql
  query DownloadAssetsOrder($id: ID!, $customerId: ID!, $after: String) {
    order(id: $id) {
      id
      name
      customer {
        id
      }
      purchasingEntity {
        ... on PurchasingCompany {
          company {
            id
          }
        }
      }
      lineItems(first: 250, after: $after) {
        nodes {
          product {
            id
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
    customer(id: $customerId) {
      companyContactProfiles {
        company {
          id
        }
      }
    }
  }
`;

const MAX_PAGES = 20;
const ORDER_ID = /^\d{1,20}$/;

/** "8825636585806" → "gid://shopify/Order/8825636585806"; anything else → null. */
export function orderGidFromParam(value) {
  const id = String(value || "").trim();
  return ORDER_ID.test(id) ? `gid://shopify/Order/${id}` : null;
}

/**
 * @param {(query: string, variables?: object) => Promise<any>} graphql see createAdminGraphql
 * @param {{ orderId: string, customerId: string | null, maxProducts?: number }} options
 * @returns {Promise<{ name: string, productIds: string[] }>}
 */
export async function loadOrderProductsForCustomer(graphql, { orderId, customerId, maxProducts = 500 }) {
  if (!customerId) {
    throw new OrderAccessError("no_customer", "The session token has no customer (sub), so the order cannot be checked.");
  }

  const productIds = [];
  const seen = new Set();
  let name = "";
  let after = null;

  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await graphql(ORDER_QUERY, { id: orderId, customerId, after });
    const order = data?.order;
    if (!order) {
      // Deleted, or older than 60 days without the read_all_orders scope.
      throw new OrderAccessError("order_not_found", `The Admin API returned no order for ${orderId}.`);
    }

    if (page === 0) {
      const ownOrder = order.customer?.id === customerId;
      const companyId = order.purchasingEntity?.company?.id;
      const customerCompanies = (data.customer?.companyContactProfiles || []).map((contact) => contact?.company?.id);
      if (!ownOrder && !(companyId && customerCompanies.includes(companyId))) {
        throw new OrderAccessError("not_allowed", `Customer ${customerId} may not see order ${orderId}.`);
      }
      name = order.name || "";
    }

    for (const node of order.lineItems?.nodes || []) {
      const id = node?.product?.id;
      if (id && !seen.has(id)) {
        seen.add(id);
        productIds.push(id);
      }
    }

    const pageInfo = order.lineItems?.pageInfo;
    if (!pageInfo?.hasNextPage || productIds.length >= maxProducts) break;
    after = pageInfo.endCursor;
  }

  return { name, productIds: productIds.slice(0, maxProducts) };
}
