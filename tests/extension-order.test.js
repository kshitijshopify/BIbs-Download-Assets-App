/* eslint-env node */
/* global globalThis */
import test from "node:test";
import assert from "node:assert/strict";
import { loadOrderProducts } from "../extensions/order-download-assets/src/download-link.js";
import { errorReason } from "../app/lib/download-assets/error-reason.js";

const ORDER = "gid://shopify/Order/8825636585806";
const QUERY = "id:8825636585806";

const page = (productIds, { name = "DIST1850", next = null } = {}) => ({
  name,
  lineItems: {
    nodes: productIds.map((id) => ({ productId: id })),
    pageInfo: { hasNextPage: Boolean(next), endCursor: next },
  },
});

const contact = ({ companyOrder = false, locations = [] } = {}) => ({
  company: { id: "gid://shopify/Company/5", orders: { nodes: companyOrder ? [{ id: ORDER }] : [] } },
  locations: {
    nodes: locations.map(([id, has]) => ({ id, orders: { nodes: has ? [{ id: ORDER }] : [] } })),
  },
});

/** Replaces global fetch with a fake Customer Account API answering by operation name. */
function mockCustomerAccountApi(t, handlers) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "shopify://customer-account/api/2026-10/graphql.json");
    const { query, variables } = JSON.parse(init.body);
    const name = query.match(/query (\w+)/)[1];
    calls.push({ name, variables });
    if (!handlers[name]) throw new Error(`unexpected query ${name}`);
    return new Response(JSON.stringify(await handlers[name](variables)));
  };
  t.after(() => (globalThis.fetch = original));
  return calls;
}

test("own order: products from order(id:), across pages, without duplicates", async (t) => {
  const calls = mockCustomerAccountApi(t, {
    OwnOrderProducts: ({ after }) => ({
      data: {
        order: after
          ? page(["gid://shopify/Product/2", "gid://shopify/Product/3"])
          : page(["gid://shopify/Product/1", null, "gid://shopify/Product/2"], { next: "c1" }),
      },
    }),
  });

  assert.deepEqual(await loadOrderProducts(ORDER), {
    name: "DIST1850",
    productIds: ["gid://shopify/Product/1", "gid://shopify/Product/2", "gid://shopify/Product/3"],
  });
  assert.deepEqual(calls.map((c) => c.name), ["OwnOrderProducts", "OwnOrderProducts"]);
});

test("B2B order of the company (main contact without a location role)", async (t) => {
  const calls = mockCustomerAccountApi(t, {
    OwnOrderProducts: () => ({ data: { order: null } }),
    FindCompanyOrder: ({ query }) => {
      assert.equal(query, QUERY);
      return { data: { customer: { companyContacts: { nodes: [contact({ companyOrder: true })] } } } };
    },
    CompanyOrderProducts: ({ companyId, query }) => {
      assert.equal(companyId, "gid://shopify/Company/5");
      assert.equal(query, QUERY);
      return { data: { company: { orders: { nodes: [page(["gid://shopify/Product/9"])] } } } };
    },
  });

  assert.deepEqual(await loadOrderProducts(ORDER), { name: "DIST1850", productIds: ["gid://shopify/Product/9"] });
  assert.deepEqual(calls.map((c) => c.name), ["OwnOrderProducts", "FindCompanyOrder", "CompanyOrderProducts"]);
});

test("B2B order of one of the contact's company locations", async (t) => {
  const calls = mockCustomerAccountApi(t, {
    OwnOrderProducts: () => ({ data: { order: null } }),
    FindCompanyOrder: () => ({
      data: {
        customer: {
          companyContacts: {
            nodes: [contact({ locations: [["gid://shopify/CompanyLocation/1", false], ["gid://shopify/CompanyLocation/77", true]] })],
          },
        },
      },
    }),
    LocationOrderProducts: ({ locationId }) => {
      assert.equal(locationId, "gid://shopify/CompanyLocation/77");
      return { data: { companyLocation: { orders: { nodes: [page(["gid://shopify/Product/4"])] } } } };
    },
  });

  assert.deepEqual(await loadOrderProducts(ORDER), { name: "DIST1850", productIds: ["gid://shopify/Product/4"] });
  assert.deepEqual(calls.map((c) => c.name), ["OwnOrderProducts", "FindCompanyOrder", "LocationOrderProducts"]);
});

const edges = (ids, { next = null } = {}) => ({
  edges: ids.map((id, i) => ({ cursor: `cur-${id}`, node: { id, name: `DIST${1000 + i}` } })),
  pageInfo: { hasNextPage: Boolean(next), endCursor: next },
});

test("the id: search finds nothing, but the order is in a location's order list (scan)", async (t) => {
  const LOC = "gid://shopify/CompanyLocation/77";
  const calls = mockCustomerAccountApi(t, {
    OwnOrderProducts: () => ({ data: { order: null } }),
    FindCompanyOrder: () => ({
      data: { customer: { companyContacts: { nodes: [contact({ locations: [["gid://shopify/CompanyLocation/1", false], [LOC, false]] })] } } },
    }),
    ScanCompanyOrders: () => ({ data: { company: { orders: edges(["gid://shopify/Order/1"]) } } }),
    ScanLocationOrders: ({ id, cursor }) => {
      if (id !== LOC) return { data: { companyLocation: { orders: edges([]) } } };
      return cursor
        ? { data: { companyLocation: { orders: edges(["gid://shopify/Order/5", ORDER]) } } }
        : { data: { companyLocation: { orders: edges(["gid://shopify/Order/9"], { next: "page2" }) } } };
    },
    LocationOrderAt: ({ id, cursor }) => {
      assert.equal(id, LOC);
      // The order right after Order/5 on the second page.
      assert.equal(cursor, "cur-gid://shopify/Order/5");
      return { data: { companyLocation: { orders: { nodes: [{ id: ORDER, ...page(["gid://shopify/Product/7"]) }] } } } };
    },
  });
  const info = t.mock.method(console, "info", () => {});

  assert.deepEqual(await loadOrderProducts(ORDER), { name: "DIST1850", productIds: ["gid://shopify/Product/7"] });
  assert.match(info.mock.calls[0].arguments[0], /found in the location's order list/);
  assert.deepEqual(
    calls.map((c) => c.name),
    ["OwnOrderProducts", "FindCompanyOrder", "ScanCompanyOrders", "ScanLocationOrders", "ScanLocationOrders", "ScanLocationOrders", "LocationOrderAt"],
  );
});

test("not found anywhere: no products, and the console lists the order lists it saw", async (t) => {
  mockCustomerAccountApi(t, {
    OwnOrderProducts: () => ({ data: { order: null } }),
    FindCompanyOrder: () => ({
      data: { customer: { companyContacts: { nodes: [contact({ locations: [["gid://shopify/CompanyLocation/1", false]] })] } } },
    }),
    ScanCompanyOrders: () => ({ data: { company: { orders: edges(["gid://shopify/Order/1", "gid://shopify/Order/2"]) } } }),
    ScanLocationOrders: () => ({ data: { companyLocation: { orders: edges([]) } } }),
  });
  const warn = t.mock.method(console, "warn", () => {});

  assert.deepEqual(await loadOrderProducts(ORDER), { name: "", productIds: [] });
  const message = warn.mock.calls[0].arguments[0];
  assert.match(message, /1 company contact\(s\) \/ 1 location\(s\)/);
  assert.match(message, /company 5: 2 order\(s\) \(newest: DIST1000, DIST1001\)/);
  assert.match(message, /location 1: 0 order\(s\)/);
});

test("API errors are thrown with Shopify's message (missing scope, protected data)", async (t) => {
  mockCustomerAccountApi(t, {
    OwnOrderProducts: () => ({ data: { order: null } }),
    FindCompanyOrder: () => ({ errors: [{ message: "Access denied for companyContacts field." }] }),
  });

  await assert.rejects(loadOrderProducts(ORDER), /Customer Account API: Access denied for companyContacts field/);
});

test("download page error codes", () => {
  const sessionError = Object.assign(new Error("Could not find a session for shop x.myshopify.com"), { name: "SessionNotFoundError" });
  assert.equal(errorReason(sessionError), "no_session");
  assert.equal(errorReason(new Error("Admin API: Access denied for files field.")), "admin_scope");
  assert.equal(errorReason(new Error("fetch failed")), "admin_api");
  assert.equal(errorReason(undefined), "admin_api");
});

test("error details: HTTP status and Shopify messages, no tokens", async () => {
  const { describeError } = await import("../app/lib/download-assets/error-reason.js");
  const http = Object.assign(new Error("Received an error response (401 Unauthorized) from Shopify: token shpat_abc123"), {
    response: { code: 401, statusText: "Unauthorized" },
  });
  assert.equal(errorReason(http), "admin_auth");
  assert.match(describeError(http), /^HTTP 401 Unauthorized \| Received an error response/);
  assert.doesNotMatch(describeError(http), /shpat_abc123/);

  const gql = Object.assign(new Error("GraphQL operation failed"), {
    body: { errors: { graphQLErrors: [{ message: "This app is not approved to access the Customer object." }] } },
  });
  assert.equal(errorReason(gql), "admin_scope");
  assert.equal(describeError(gql), "This app is not approved to access the Customer object.");
  assert.equal(describeError(undefined), "");
});

test("the body of a refused Admin API response is read, without tokens or HTML", async () => {
  const { readErrorBody, describeErrorWithBody } = await import("../app/lib/download-assets/error-reason.js");
  const make = (text) =>
    Object.assign(new Error("Received an error response (403 Forbidden) from Shopify"), {
      response: {
        code: 403,
        statusText: "Forbidden",
        body: { errors: { networkStatusCode: 403, message: "GraphQL Client: Forbidden", response: new Response(text) } },
      },
    });

  assert.equal(
    await readErrorBody(make('{"errors":"Non-expiring access tokens are no longer accepted. shpat_secret123"}')),
    '{"errors":"Non-expiring access tokens are no longer accepted. [token]"}',
  );
  assert.equal(await readErrorBody(make("<html><body><h1>Access denied</h1></body></html>")), "Access denied");
  assert.match(await describeErrorWithBody(make("blocked")), /^HTTP 403 Forbidden \| .* \| body: blocked$/);
  assert.equal(await readErrorBody(new Error("plain")), "");
});
