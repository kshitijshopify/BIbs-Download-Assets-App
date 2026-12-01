/* eslint-env node */
/* global globalThis */
import test from "node:test";
import assert from "node:assert/strict";
import { loadOrderProducts } from "../extensions/order-download-assets/src/download-link.js";

const ORDER = "gid://shopify/Order/8825636585806";
const LOCATION = "gid://shopify/CompanyLocation/77";

const page = (productIds, { name = "DIST1850", next = null } = {}) => ({
  name,
  lineItems: {
    nodes: productIds.map((id) => ({ productId: id })),
    pageInfo: { hasNextPage: Boolean(next), endCursor: next },
  },
});

/** Replaces global fetch with a fake Customer Account API answering by operation name. */
function mockCustomerAccountApi(handlers) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "shopify://customer-account/api/2026-10/graphql.json");
    const { query, variables } = JSON.parse(init.body);
    const name = query.match(/query (\w+)/)[1];
    calls.push({ name, variables });
    const body = await handlers[name](variables);
    return new Response(JSON.stringify(body));
  };
  return { calls, restore: () => (globalThis.fetch = original) };
}

test("the customer's own order: products from order(id:), across pages, without duplicates", async (t) => {
  const api = mockCustomerAccountApi({
    OrderProducts: ({ after }) => ({
      data: {
        order: after
          ? page(["gid://shopify/Product/2", "gid://shopify/Product/3"])
          : page(["gid://shopify/Product/1", null, "gid://shopify/Product/2"], { next: "c1" }),
      },
    }),
  });
  t.after(api.restore);

  assert.deepEqual(await loadOrderProducts(ORDER), {
    name: "DIST1850",
    productIds: ["gid://shopify/Product/1", "gid://shopify/Product/2", "gid://shopify/Product/3"],
  });
  assert.deepEqual(api.calls.map((c) => c.name), ["OrderProducts", "OrderProducts"]);
});

test("a B2B order placed for the company location is found through the customer's locations", async (t) => {
  const api = mockCustomerAccountApi({
    OrderProducts: () => ({ data: { order: null } }),
    OrderLocation: ({ query }) => {
      assert.equal(query, "id:8825636585806");
      return {
        data: {
          customer: {
            companyContacts: {
              nodes: [
                {
                  locations: {
                    nodes: [
                      { id: "gid://shopify/CompanyLocation/1", orders: { nodes: [] } },
                      { id: LOCATION, orders: { nodes: [{ id: ORDER }] } },
                    ],
                  },
                },
              ],
            },
          },
        },
      };
    },
    LocationOrderProducts: ({ locationId, query }) => {
      assert.equal(locationId, LOCATION);
      assert.equal(query, "id:8825636585806");
      return { data: { companyLocation: { orders: { nodes: [page(["gid://shopify/Product/9"])] } } } };
    },
  });
  t.after(api.restore);

  assert.deepEqual(await loadOrderProducts(ORDER), { name: "DIST1850", productIds: ["gid://shopify/Product/9"] });
  assert.deepEqual(api.calls.map((c) => c.name), ["OrderProducts", "OrderLocation", "LocationOrderProducts"]);
});

test("no products when the order is in none of the customer's locations", async (t) => {
  const api = mockCustomerAccountApi({
    OrderProducts: () => ({ data: { order: null } }),
    OrderLocation: () => ({ data: { customer: { companyContacts: { nodes: [] } } } }),
  });
  t.after(api.restore);
  const warn = t.mock.method(console, "warn", () => {});

  assert.deepEqual(await loadOrderProducts(ORDER), { name: "", productIds: [] });
  assert.equal(warn.mock.callCount(), 1);
});

test("API errors are thrown with Shopify's message (missing scope, protected data)", async (t) => {
  const api = mockCustomerAccountApi({
    OrderProducts: () => ({ data: { order: null } }),
    OrderLocation: () => ({ errors: [{ message: "Access denied for companyContacts field." }] }),
  });
  t.after(api.restore);

  await assert.rejects(loadOrderProducts(ORDER), /Customer Account API: Access denied for companyContacts field/);
});
