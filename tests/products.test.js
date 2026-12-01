/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import {
  PRODUCT_BATCH_SIZE,
  assetKey,
  createAdminGraphql,
  descriptionLinkUrls,
  fileAssetFrom,
  fileIdsFrom,
  loadDownloadProducts,
} from "../app/lib/download-assets/products.server.js";

const CDN = "https://cdn.shopify.com/s/files/1/0123/4567/8901/files/";
const SHOP = "bibs-test.myshopify.com";

function product(id, overrides = {}) {
  return {
    id: `gid://shopify/Product/${id}`,
    title: `Product ${id}`,
    status: "ACTIVE",
    descriptionHtml: "",
    featuredMedia: { preview: { image: { url: `${CDN}p${id}.jpg?width=120` } } },
    media: {
      nodes: [{ image: { url: `${CDN}p${id}.jpg?v=1` } }, {} /* a video in the product media */],
      pageInfo: { hasNextPage: false, endCursor: null },
    },
    downloadFiles: null,
    ...overrides,
  };
}

/** A fake Admin API: answers by operation name and records the calls. */
function fakeGraphql({ products = [], files = [], media = {}, domain = "https://bibs.example" } = {}) {
  const calls = [];
  const byId = new Map(products.map((p) => [p.id, p]));
  const filesById = new Map(files.map((f) => [f.id, f]));
  const graphql = async (query, variables = {}) => {
    const name = query.match(/query (\w+)/)[1];
    calls.push({ name, variables });
    switch (name) {
      case "DownloadAssetsShop":
        return { shop: { primaryDomain: { url: domain } } };
      case "DownloadAssetsProducts":
        return { nodes: variables.ids.map((id) => byId.get(id) || null) };
      case "DownloadAssetsProductMedia":
        return { product: { media: media[`${variables.id}|${variables.after}`] } };
      case "DownloadAssetsFiles":
        return { nodes: variables.ids.map((id) => filesById.get(id) || null) };
      default:
        throw new Error(`unexpected query ${name}`);
    }
  };
  return { graphql, calls };
}

test("loads products in link order and leaves out drafts and deleted products", async () => {
  const { graphql } = fakeGraphql({
    products: [product(1), product(2, { status: "DRAFT" }), product(3, { status: "ARCHIVED" })],
  });
  const ids = [3, 2, 99, 1].map((id) => `gid://shopify/Product/${id}`);
  const result = await loadDownloadProducts(graphql, ids, { shop: SHOP });

  assert.deepEqual(
    result.map((p) => p.id),
    ["gid://shopify/Product/3", "gid://shopify/Product/1"],
  );
  assert.deepEqual(result[1], {
    id: "gid://shopify/Product/1",
    title: "Product 1",
    thumb: `${CDN}p1.jpg?width=120`,
    assets: [{ type: "image", key: "files/p1.jpg", urls: [`${CDN}p1.jpg?v=1`] }],
  });
});

test("collects metafield files, the largest MP4 and description links", async () => {
  const p = product(1, {
    descriptionHtml: `
      <a href="/cdn/shop/files/Guide.pdf?v=4">Guide</a>
      <a href="${CDN}Spec.pdf">Spec</a>`,
    downloadFiles: {
      type: "list.file_reference",
      value: JSON.stringify(["gid://shopify/MediaImage/10", "gid://shopify/Video/11", "gid://shopify/GenericFile/12", "gid://shopify/GenericFile/404"]),
    },
  });
  const { graphql } = fakeGraphql({
    products: [p],
    files: [
      { id: "gid://shopify/MediaImage/10", image: { url: `${CDN}lifestyle.png?v=2` } },
      {
        id: "gid://shopify/Video/11",
        sources: [
          { url: "https://cdn.shopify.com/videos/c/vp/a/a.HD-1080p.mp4", mimeType: "video/mp4", height: 1080 },
          { url: "https://cdn.shopify.com/videos/c/vp/a/a.m3u8", mimeType: "application/x-mpegURL", height: 2160 },
          { url: "https://cdn.shopify.com/videos/c/vp/a/a.SD-480p.mp4", mimeType: "video/mp4", height: 480 },
        ],
      },
      { id: "gid://shopify/GenericFile/12", url: `${CDN}Catalogue.zip?v=9` },
    ],
  });

  const [result] = await loadDownloadProducts(graphql, [p.id], { shop: SHOP });
  assert.deepEqual(result.assets, [
    { type: "image", key: "files/p1.jpg", urls: [`${CDN}p1.jpg?v=1`] },
    { type: "image", key: "files/lifestyle.png", urls: [`${CDN}lifestyle.png?v=2`] },
    {
      type: "file",
      key: "cdn.shopify.com/videos/c/vp/a/a.HD-1080p.mp4",
      urls: ["https://cdn.shopify.com/videos/c/vp/a/a.HD-1080p.mp4"],
    },
    { type: "file", key: "files/Catalogue.zip", urls: [`${CDN}Catalogue.zip?v=9`] },
    {
      type: "file",
      key: "files/Guide.pdf",
      urls: [`${CDN}Guide.pdf?v=4`, "https://bibs.example/cdn/shop/files/Guide.pdf?v=4"],
    },
    { type: "file", key: "files/Spec.pdf", urls: [`${CDN}Spec.pdf`] },
  ]);
});

test("follows media pagination for products with many images", async () => {
  const p = product(1, {
    media: { nodes: [{ image: { url: `${CDN}a.jpg` } }], pageInfo: { hasNextPage: true, endCursor: "c1" } },
  });
  const { graphql } = fakeGraphql({
    products: [p],
    media: {
      [`${p.id}|c1`]: { nodes: [{ image: { url: `${CDN}b.jpg` } }], pageInfo: { hasNextPage: true, endCursor: "c2" } },
      [`${p.id}|c2`]: { nodes: [{ image: { url: `${CDN}c.jpg` } }], pageInfo: { hasNextPage: false, endCursor: null } },
    },
  });
  const [result] = await loadDownloadProducts(graphql, [p.id], { shop: SHOP });
  assert.deepEqual(result.assets.map((a) => a.key), ["files/a.jpg", "files/b.jpg", "files/c.jpg"]);
});

test("queries products in batches and loads each file once", async () => {
  const shared = { type: "list.file_reference", value: JSON.stringify(["gid://shopify/GenericFile/1"]) };
  const products = Array.from({ length: PRODUCT_BATCH_SIZE * 2 + 3 }, (_, i) => product(i + 1, { downloadFiles: shared }));
  const { graphql, calls } = fakeGraphql({
    products,
    files: [{ id: "gid://shopify/GenericFile/1", url: `${CDN}Shared.pdf` }],
  });
  const result = await loadDownloadProducts(graphql, products.map((p) => p.id), { shop: SHOP });

  assert.equal(result.length, products.length);
  assert.equal(calls.filter((c) => c.name === "DownloadAssetsProducts").length, 3);
  const fileCalls = calls.filter((c) => c.name === "DownloadAssetsFiles");
  assert.deepEqual(fileCalls.map((c) => c.variables.ids), [["gid://shopify/GenericFile/1"]]);
});

test("falls back to the myshopify domain when the shop query fails", async () => {
  const p = product(1, { descriptionHtml: '<a href="/cdn/shop/files/Guide.pdf">Guide</a>', media: { nodes: [], pageInfo: {} } });
  const { graphql } = fakeGraphql({ products: [p] });
  const failingShop = async (query, variables) => {
    if (query.includes("DownloadAssetsShop")) throw new Error("no access");
    return graphql(query, variables);
  };
  const [result] = await loadDownloadProducts(failingShop, [p.id], { shop: SHOP });
  // No cdn.shopify.com URL to learn the shop's file path from: storefront URL only.
  assert.deepEqual(result.assets[0].urls, [`https://${SHOP}/cdn/shop/files/Guide.pdf`]);
});

test("returns nothing for no products without calling the API", async () => {
  const { graphql, calls } = fakeGraphql();
  assert.deepEqual(await loadDownloadProducts(graphql, [], { shop: SHOP }), []);
  assert.equal(calls.length, 0);
});

test("fileIdsFrom reads list and single file metafields", () => {
  assert.deepEqual(fileIdsFrom({ type: "list.file_reference", value: '["gid://shopify/GenericFile/1","x"]' }), [
    "gid://shopify/GenericFile/1",
  ]);
  assert.deepEqual(fileIdsFrom({ type: "file_reference", value: "gid://shopify/MediaImage/2" }), ["gid://shopify/MediaImage/2"]);
  assert.deepEqual(fileIdsFrom({ type: "list.file_reference", value: "not json" }), []);
  assert.deepEqual(fileIdsFrom(null), []);
});

test("fileAssetFrom skips videos without an MP4 and unknown nodes", () => {
  assert.equal(fileAssetFrom({ sources: [{ url: "https://x/a.m3u8", mimeType: "application/x-mpegURL" }] }), null);
  assert.equal(fileAssetFrom({ id: "gid://shopify/Model3d/1" }), null);
  assert.equal(fileAssetFrom(null), null);
});

test("description links only resolve to Shopify file URLs", () => {
  const options = { cdnPrefix: CDN, storefrontOrigin: "https://bibs.example" };
  assert.deepEqual(descriptionLinkUrls("//cdn.shopify.com/s/files/1/2/files/a.pdf", options), [
    "https://cdn.shopify.com/s/files/1/2/files/a.pdf",
  ]);
  assert.deepEqual(descriptionLinkUrls("https://other.example/cdn/shop/files/a.pdf", options), [
    `${CDN}a.pdf`,
    "https://bibs.example/cdn/shop/files/a.pdf",
  ]);
  assert.deepEqual(descriptionLinkUrls("https://evil.example/cdn.shopify.com/s/files/1/files/a.pdf", options), []);
});

test("assetKey gives the same key for the same Shopify file on any domain", () => {
  assert.equal(assetKey(`${CDN}a.jpg?v=1`), "files/a.jpg");
  assert.equal(assetKey("https://bibs.example/cdn/shop/files/a.jpg"), "files/a.jpg");
});

test("createAdminGraphql retries when throttled and surfaces other errors", async () => {
  let attempts = 0;
  const admin = {
    graphql: async () => {
      attempts++;
      if (attempts < 3) throw Object.assign(new Error("GraphQL Client: error"), { body: { errors: { graphQLErrors: [{ extensions: { code: "THROTTLED" } }] } } });
      return { json: async () => ({ data: { ok: true } }) };
    },
  };
  const graphql = createAdminGraphql(admin, { sleep: async () => {} });
  assert.deepEqual(await graphql("query X { x }"), { ok: true });
  assert.equal(attempts, 3);

  const failing = createAdminGraphql(
    { graphql: async () => ({ json: async () => ({ errors: [{ message: "Field 'nope' doesn't exist" }] }) }) },
    { sleep: async () => {} },
  );
  await assert.rejects(failing("query X { nope }"), /nope/);
});
