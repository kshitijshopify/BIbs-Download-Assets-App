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

test("not found anywhere: no products, and the console says what was searched", async (t) => {
  mockCustomerAccountApi(t, {
    OwnOrderProducts: () => ({ data: { order: null } }),
    FindCompanyOrder: () => ({
      data: { customer: { companyContacts: { nodes: [contact({ locations: [["gid://shopify/CompanyLocation/1", false]] })] } } },
    }),
  });
  const warn = t.mock.method(console, "warn", () => {});

  assert.deepEqual(await loadOrderProducts(ORDER), { name: "", productIds: [] });
  assert.match(warn.mock.calls[0].arguments[0], /1 company contact\(s\) \/ 1 location\(s\)/);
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
