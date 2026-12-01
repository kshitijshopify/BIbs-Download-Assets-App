/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import {
  OrderAccessError,
  loadOrderProductsForCustomer,
  orderGidFromParam,
} from "../app/lib/download-assets/order-products.server.js";

const ORDER = "gid://shopify/Order/8825636585806";
const CUSTOMER = "gid://shopify/Customer/42";
const COMPANY = "gid://shopify/Company/5";

function fakeAdmin({ order, companies = [] }) {
  const calls = [];
  const graphql = async (query, variables) => {
    calls.push(variables);
    const pageOrder =
      order && typeof order.pages === "object"
        ? { ...order, lineItems: order.pages[variables.after || "first"] }
        : order;
    return {
      order: pageOrder,
      customer: { companyContactProfiles: companies.map((id) => ({ company: { id } })) },
    };
  };
  return { graphql, calls };
}

const lineItems = (ids, next = null) => ({
  nodes: ids.map((id) => ({ product: id ? { id } : null })),
  pageInfo: { hasNextPage: Boolean(next), endCursor: next },
});

const isAccessError = (code) => (error) => error instanceof OrderAccessError && error.code === code;

test("a contact of the order's company gets its products (B2B order placed by someone else)", async () => {
  const { graphql, calls } = fakeAdmin({
    order: {
      name: "DIST1850",
      customer: { id: "gid://shopify/Customer/7" },
      purchasingEntity: { company: { id: COMPANY } },
      pages: {
        first: lineItems(["gid://shopify/Product/1", null, "gid://shopify/Product/2"], "c1"),
        c1: lineItems(["gid://shopify/Product/2", "gid://shopify/Product/3"]),
      },
    },
    companies: ["gid://shopify/Company/99", COMPANY],
  });

  assert.deepEqual(await loadOrderProductsForCustomer(graphql, { orderId: ORDER, customerId: CUSTOMER }), {
    name: "DIST1850",
    productIds: ["gid://shopify/Product/1", "gid://shopify/Product/2", "gid://shopify/Product/3"],
  });
  assert.deepEqual(calls[0], { id: ORDER, customerId: CUSTOMER, after: null });
  assert.equal(calls[1].after, "c1");
});

test("the customer's own order (not B2B) is allowed", async () => {
  const { graphql } = fakeAdmin({
    order: { name: "#1001", customer: { id: CUSTOMER }, purchasingEntity: { id: CUSTOMER }, lineItems: lineItems(["gid://shopify/Product/1"]) },
  });
  assert.deepEqual(await loadOrderProductsForCustomer(graphql, { orderId: ORDER, customerId: CUSTOMER }), {
    name: "#1001",
    productIds: ["gid://shopify/Product/1"],
  });
});

test("another company's order, or another customer's order, is refused", async () => {
  const otherCompany = fakeAdmin({
    order: { name: "DIST1", customer: { id: "gid://shopify/Customer/7" }, purchasingEntity: { company: { id: COMPANY } }, lineItems: lineItems([]) },
    companies: ["gid://shopify/Company/99"],
  });
  await assert.rejects(loadOrderProductsForCustomer(otherCompany.graphql, { orderId: ORDER, customerId: CUSTOMER }), isAccessError("not_allowed"));

  const otherCustomer = fakeAdmin({
    order: { name: "#2", customer: { id: "gid://shopify/Customer/7" }, purchasingEntity: null, lineItems: lineItems([]) },
  });
  await assert.rejects(loadOrderProductsForCustomer(otherCustomer.graphql, { orderId: ORDER, customerId: CUSTOMER }), isAccessError("not_allowed"));
});

test("no order (older than 60 days without read_all_orders) and no customer in the token", async () => {
  const missing = fakeAdmin({ order: null });
  await assert.rejects(loadOrderProductsForCustomer(missing.graphql, { orderId: ORDER, customerId: CUSTOMER }), isAccessError("order_not_found"));

  await assert.rejects(loadOrderProductsForCustomer(missing.graphql, { orderId: ORDER, customerId: null }), isAccessError("no_customer"));
  assert.equal(missing.calls.length, 1, "no API call without a customer");
});

test("order ID parameter", () => {
  assert.equal(orderGidFromParam("8825636585806"), ORDER);
  assert.equal(orderGidFromParam(" 12 "), "gid://shopify/Order/12");
  assert.equal(orderGidFromParam("gid://shopify/Order/1"), null);
  assert.equal(orderGidFromParam("1; drop"), null);
  assert.equal(orderGidFromParam(null), null);
});
