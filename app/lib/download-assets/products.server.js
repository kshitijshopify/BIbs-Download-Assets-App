import { fileLinksFromHtml } from "./description-links.js";

/**
 * Loads the products of a download link from the Admin API and returns them in the
 * shape the download page uses (the same data as the theme's download-assets-data
 * section, see snippets/download-assets-product.liquid):
 *
 *   { id, title, thumb, assets: [{ type: "image" | "file", key, urls: [url, ...fallbacks] }] }
 *
 * Files per product:
 * - every image in the product media
 * - every file in the metafield custom.download_files (list of files): images, videos
 *   (largest MP4) and any other file such as PDF or ZIP
 * - every uploaded file linked in the description
 *
 * `key` identifies the file for de-duplication: files/<name> for Shopify file URLs
 * (the same file as cdn.shopify.com/s/files/.../files/<name> or /cdn/shop/files/<name>),
 * host + path for anything else.
 *
 * Draft products are left out (they are not for sale, and the link's product list
 * comes from the customer's browser). Deleted products are left out too.
 */

export const PRODUCT_BATCH_SIZE = 10;
const QUERY_CONCURRENCY = 3;
const FILE_BATCH_SIZE = 100;
const MEDIA_PAGE_SIZE = 50;
const DOWNLOAD_FILES = { namespace: "custom", key: "download_files" };

const PRODUCTS_QUERY = `#graphql
  query DownloadAssetsProducts($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Product {
        id
        title
        status
        descriptionHtml
        featuredMedia {
          preview {
            image {
              url(transform: { maxWidth: 120, maxHeight: 120 })
            }
          }
        }
        media(first: ${MEDIA_PAGE_SIZE}) {
          nodes {
            ... on MediaImage {
              image {
                url
              }
            }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
        downloadFiles: metafield(namespace: "${DOWNLOAD_FILES.namespace}", key: "${DOWNLOAD_FILES.key}") {
          type
          value
        }
      }
    }
  }
`;

const PRODUCT_MEDIA_QUERY = `#graphql
  query DownloadAssetsProductMedia($id: ID!, $after: String) {
    product(id: $id) {
      media(first: 100, after: $after) {
        nodes {
          ... on MediaImage {
            image {
              url
            }
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`;

const FILES_QUERY = `#graphql
  query DownloadAssetsFiles($ids: [ID!]!) {
    nodes(ids: $ids) {
      id
      ... on MediaImage {
        image {
          url
        }
      }
      ... on Video {
        sources {
          url
          mimeType
          height
        }
      }
      ... on GenericFile {
        url
      }
    }
  }
`;

const SHOP_QUERY = `#graphql
  query DownloadAssetsShop {
    shop {
      primaryDomain {
        url
      }
    }
  }
`;

/**
 * Wraps the Admin API client from `unauthenticated.admin(shop)` as
 * `(query, variables) => data`, retrying when Shopify throttles the request.
 */
export function createAdminGraphql(admin, { sleep = defaultSleep, attempts = 4 } = {}) {
  return async function graphql(query, variables) {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await admin.graphql(query, { variables });
        const body = await response.json();
        if (body.errors?.length) {
          const error = new Error(`Admin API: ${body.errors.map((e) => e.message).join("; ")}`);
          error.body = body;
          throw error;
        }
        return body.data;
      } catch (error) {
        if (attempt < attempts && isThrottled(error)) {
          await sleep(1000 * attempt);
          continue;
        }
        throw error;
      }
    }
  };
}

function isThrottled(error) {
  let text = String(error?.message || error);
  try {
    text += JSON.stringify(error?.body ?? "");
  } catch {
    // ignore
  }
  return /throttl/i.test(text);
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function chunk(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/** Like Promise.all(items.map(worker)), with at most `limit` workers running at once. */
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

/**
 * @param {(query: string, variables?: object) => Promise<any>} graphql see createAdminGraphql
 * @param {string[]} productIds product GIDs, in the order the products should be listed
 * @param {{ shop: string }} options
 */
export async function loadDownloadProducts(graphql, productIds, { shop }) {
  if (productIds.length === 0) return [];

  const [shopData, batches] = await Promise.all([
    graphql(SHOP_QUERY).catch(() => null),
    mapLimit(chunk(productIds, PRODUCT_BATCH_SIZE), QUERY_CONCURRENCY, (ids) => graphql(PRODUCTS_QUERY, { ids })),
  ]);

  const products = batches
    .flatMap((data) => data?.nodes || [])
    .filter((node) => node && node.id && node.status !== "DRAFT");

  // Products with more images than the first page.
  const imageUrls = new Map();
  await mapLimit(products, QUERY_CONCURRENCY, async (product) => {
    const urls = imageUrlsFrom(product.media?.nodes);
    let pageInfo = product.media?.pageInfo;
    while (pageInfo?.hasNextPage) {
      const data = await graphql(PRODUCT_MEDIA_QUERY, { id: product.id, after: pageInfo.endCursor });
      urls.push(...imageUrlsFrom(data?.product?.media?.nodes));
      pageInfo = data?.product?.media?.pageInfo;
    }
    imageUrls.set(product.id, urls);
  });

  // Files in custom.download_files, loaded once for all products.
  const fileIdsByProduct = new Map(products.map((product) => [product.id, fileIdsFrom(product.downloadFiles)]));
  const allFileIds = [...new Set([...fileIdsByProduct.values()].flat())];
  const files = new Map();
  for (const ids of chunk(allFileIds, FILE_BATCH_SIZE)) {
    const data = await graphql(FILES_QUERY, { ids });
    for (const node of data?.nodes || []) {
      const file = fileAssetFrom(node);
      if (file) files.set(node.id, file);
    }
  }

  const cdnPrefix = findCdnPrefix([...[...imageUrls.values()].flat(), ...[...files.values()].map((file) => file.url)]);
  const storefrontOrigin = originOf(shopData?.shop?.primaryDomain?.url) || `https://${shop}`;

  return products.map((product) => {
    const assets = [];
    for (const url of imageUrls.get(product.id) || []) {
      const asset = makeAsset("image", [url]);
      if (asset) assets.push(asset);
    }
    for (const id of fileIdsByProduct.get(product.id) || []) {
      const file = files.get(id);
      const asset = file && makeAsset(file.type, [file.url]);
      if (asset) assets.push(asset);
    }
    for (const href of fileLinksFromHtml(product.descriptionHtml)) {
      const asset = makeAsset("file", descriptionLinkUrls(href, { cdnPrefix, storefrontOrigin }));
      if (asset) assets.push(asset);
    }

    return {
      id: product.id,
      title: product.title || "",
      thumb: product.featuredMedia?.preview?.image?.url || null,
      assets,
    };
  });
}

function imageUrlsFrom(nodes) {
  return (nodes || []).map((node) => node?.image?.url).filter(Boolean);
}

/** GIDs in a file metafield: list.file_reference (JSON array) or file_reference. */
export function fileIdsFrom(metafield) {
  if (!metafield?.value) return [];
  if (String(metafield.type || "").startsWith("list.")) {
    try {
      const ids = JSON.parse(metafield.value);
      return Array.isArray(ids) ? ids.filter((id) => typeof id === "string" && id.startsWith("gid://")) : [];
    } catch {
      return [];
    }
  }
  return metafield.value.startsWith("gid://") ? [metafield.value] : [];
}

/** A file node as { type, url }: images as images, videos as their largest MP4, the rest by URL. */
export function fileAssetFrom(node) {
  if (!node) return null;
  if (node.image?.url) return { type: "image", url: node.image.url };
  if (Array.isArray(node.sources)) {
    const mp4 = node.sources
      .filter((source) => source?.url && source.mimeType === "video/mp4")
      .sort((a, b) => (a.height || 0) - (b.height || 0))
      .pop();
    return mp4 ? { type: "file", url: mp4.url } : null;
  }
  if (node.url) return { type: "file", url: node.url };
  return null;
}

const SHOPIFY_FILE_PATH = /^\/s\/files\/(?:\d+\/)+files\/(.+)$/;
const STOREFRONT_FILE_PATH = /^\/cdn\/shop\/files\/(.+)$/;

/** "https://cdn.shopify.com/s/files/1/0123/4567/files/" taken from a URL of this shop's files. */
export function findCdnPrefix(urls) {
  for (const value of urls) {
    const url = parseUrl(value);
    if (!url || url.hostname !== "cdn.shopify.com") continue;
    const match = url.pathname.match(/^(\/s\/files\/(?:\d+\/)+files\/)/);
    if (match) return `https://cdn.shopify.com${match[1]}`;
  }
  return null;
}

/**
 * Download URLs for a description link, best first. Links to /cdn/shop/files/<name> (on
 * any of the shop's domains) become the cdn.shopify.com URL of the same file, with the
 * storefront URL as fallback, so the browser can fetch them cross-origin.
 */
export function descriptionLinkUrls(href, { cdnPrefix, storefrontOrigin }) {
  const url = parseUrl(href.startsWith("//") ? `https:${href}` : href, storefrontOrigin);
  if (!url) return [];

  if (url.hostname === "cdn.shopify.com" && SHOPIFY_FILE_PATH.test(url.pathname)) {
    url.protocol = "https:";
    return [url.href];
  }

  const match = url.pathname.match(STOREFRONT_FILE_PATH);
  if (!match) return [];
  const urls = [];
  if (cdnPrefix) urls.push(`${cdnPrefix}${match[1]}${url.search}`);
  urls.push(`${storefrontOrigin}${url.pathname}${url.search}`);
  return urls;
}

/** @returns {{ type: string, key: string, urls: string[] } | null} */
export function makeAsset(type, candidates) {
  const urls = [];
  for (const candidate of candidates) {
    const url = parseUrl(candidate);
    if (!url || url.protocol !== "https:") continue;
    // Without a size, Shopify's image CDN returns the original upload.
    if (type === "image") ["width", "height", "crop"].forEach((param) => url.searchParams.delete(param));
    if (!urls.includes(url.href)) urls.push(url.href);
  }
  if (urls.length === 0) return null;
  return { type, key: assetKey(urls[0]), urls };
}

export function assetKey(value) {
  const url = parseUrl(value);
  if (!url) return String(value);
  const match = url.pathname.match(SHOPIFY_FILE_PATH) || url.pathname.match(STOREFRONT_FILE_PATH);
  if (match) return `files/${match[1]}`;
  return url.host + url.pathname;
}

function parseUrl(value, base) {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
}

function originOf(value) {
  const url = parseUrl(value);
  return url && url.protocol === "https:" ? url.origin : null;
}
