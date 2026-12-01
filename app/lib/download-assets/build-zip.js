import { crc32, createZip } from "./zip.js";

/**
 * Builds the "images & files" ZIP in the browser, like the theme's
 * assets/download-assets.js does on the product and cart pages:
 *
 * - files with the same key (URL) are fetched once
 * - files with identical content are stored once
 * - a file used by more than one selected product goes into a shared folder,
 *   every other file into a folder named after its product
 * - a single product gets no folders
 *
 * Products come from the download page loader (products.server.js):
 *   { id, title, assets: [{ type, key, urls }] }
 */

const CONCURRENCY = 4;
// Browsers hold the whole ZIP in memory, and ZIP32 caps out at 4 GB / 65,535 entries.
export const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_ENTRIES = 0xffff;
// Shopify's image CDN can answer with WebP/AVIF; the file extension follows the real format.
const IMAGE_EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
};

export class DownloadError extends Error {
  /** @param {"no_files" | "too_large" | "error"} code */
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function sanitizeName(value, maxLength = 120) {
  const clean = String(value || "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[. ]+|[. ]+$/g, "");
  if (clean.length <= maxLength) return clean;

  const dot = clean.lastIndexOf(".");
  const extension = dot > 0 && clean.length - dot <= 10 ? clean.slice(dot) : "";
  return clean.slice(0, maxLength - extension.length).trim() + extension;
}

export function fileNameFromUrl(value) {
  let last = "";
  try {
    last = new URL(value).pathname.split("/").pop();
  } catch {
    last = String(value || "").split("?")[0].split("/").pop();
  }
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    // Keep the encoded name.
  }
  return sanitizeName(name) || "file";
}

export function withImageExtension(name, contentType) {
  const mime = String(contentType || "").split(";")[0].trim().toLowerCase();
  const extension = IMAGE_EXTENSIONS[mime];
  if (!extension) return name;

  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const current = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (current === extension || (extension === "jpg" && current === "jpeg")) return name;
  return `${base}.${extension}`;
}

export function uniquePath(folder, name, usedPaths) {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  let path = folder + name;
  for (let n = 2; usedPaths.has(path.toLowerCase()); n++) path = `${folder}${base} (${n})${extension}`;
  usedPaths.add(path.toLowerCase());
  return path;
}

/** Unique files (by key) across the given products, each with the products that use it. */
export function collectAssets(products) {
  const assets = new Map();
  for (const product of products) {
    for (const item of product.assets || []) {
      if (!item || !item.key || !Array.isArray(item.urls) || item.urls.length === 0) continue;
      let asset = assets.get(item.key);
      if (!asset) {
        asset = { name: fileNameFromUrl(item.urls[0]), urls: item.urls, owners: new Set() };
        assets.set(item.key, asset);
      }
      asset.owners.add(product.id);
    }
  }
  return [...assets.values()];
}

export function productFolders(products, sharedFolder) {
  const folders = new Map();
  const used = new Set([sharedFolder.toLowerCase()]);
  for (const product of products) {
    const base = sanitizeName(product.title, 80) || String(product.id).split("/").pop();
    let folder = base;
    for (let n = 2; used.has(folder.toLowerCase()); n++) folder = `${base} (${n})`;
    used.add(folder.toLowerCase());
    folders.set(product.id, folder);
  }
  return folders;
}

async function fetchFile(urls, signal, fetchImpl) {
  let lastError;
  for (const url of urls) {
    try {
      const response = await fetchImpl(url, {
        signal,
        mode: "cors",
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
      return {
        buffer: await response.arrayBuffer(),
        contentType: response.headers.get("content-type") || "",
      };
    } catch (error) {
      if (signal.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

async function contentKey(buffer, crc) {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return `${buffer.byteLength}:${crc}`;
}

async function runPool(items, limit, signal, worker) {
  let next = 0;
  const runner = async () => {
    while (next < items.length && !signal.aborted) await worker(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runner));
}

/**
 * Fetches every asset of the products and packs them into a ZIP.
 * @param {{ id: string, title: string, assets: object[] }[]} products
 * @param {{ sharedFolder: string, signal: AbortSignal, onProgress?: (done: number, total: number) => void, fetchImpl?: typeof fetch }} options
 * @returns {Promise<{ blob: Blob, failed: number, files: number }>}
 */
export async function buildAssetsZip(products, { sharedFolder, signal, onProgress = () => {}, fetchImpl = fetch }) {
  const assets = collectAssets(products);
  if (assets.length === 0) throw new DownloadError("no_files");
  if (assets.length > MAX_ENTRIES) throw new DownloadError("too_large");

  let done = 0;
  let totalBytes = 0;
  let failed = 0;
  onProgress(done, assets.length);

  await runPool(assets, CONCURRENCY, signal, async (asset) => {
    try {
      const { buffer, contentType } = await fetchFile(asset.urls, signal, fetchImpl);
      totalBytes += buffer.byteLength;
      if (totalBytes > MAX_TOTAL_BYTES) throw new DownloadError("too_large");

      asset.size = buffer.byteLength;
      asset.crc = crc32(new Uint8Array(buffer));
      asset.hash = await contentKey(buffer, asset.crc);
      asset.name = withImageExtension(asset.name, contentType);
      asset.blob = new Blob([buffer]);
    } catch (error) {
      if (signal.aborted || error instanceof DownloadError) throw error;
      console.warn("[download-assets] Skipped a file:", asset.urls[0], error);
      failed++;
    } finally {
      onProgress(++done, assets.length);
    }
  });
  if (signal.aborted) throw new DOMException("The download was cancelled.", "AbortError");

  // The same file can be uploaded more than once under different names: keep one copy.
  const files = new Map();
  for (const asset of assets) {
    if (!asset.blob) continue;
    const existing = files.get(asset.hash);
    if (existing) asset.owners.forEach((owner) => existing.owners.add(owner));
    else files.set(asset.hash, asset);
  }
  if (files.size === 0) throw new DownloadError("error");

  const folders = productFolders(products, sharedFolder);
  const flat = products.length === 1;
  const usedPaths = new Set();
  const entries = [...files.values()]
    .map((file) => ({ file, shared: file.owners.size > 1 }))
    .sort((a, b) => Number(a.shared) - Number(b.shared))
    .map(({ file, shared }) => {
      const folder = flat ? "" : `${shared ? sharedFolder : folders.get(file.owners.values().next().value)}/`;
      return { path: uniquePath(folder, file.name, usedPaths), blob: file.blob, size: file.size, crc: file.crc };
    });

  return { blob: createZip(entries), failed, files: entries.length };
}

export function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** "Files: [count]" + { count: 3 } → "Files: 3" (the theme's placeholder style). */
export function format(template, values) {
  return String(template || "").replace(/\[(\w+)\]/g, (match, key) => (key in values ? values[key] : match));
}

/** "#1001" → "order-1001-assets" */
export function zipNameForOrder(orderName) {
  const name = sanitizeName(String(orderName || "").replace(/^#/, ""), 60);
  return name ? `order-${name}-assets` : "order-assets";
}
