/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { crc32 as zlibCrc32 } from "node:zlib";
import {
  DownloadError,
  buildAssetsZip,
  collectAssets,
  fileNameFromUrl,
  format,
  productFolders,
  sanitizeName,
  withImageExtension,
  zipNameForOrder,
} from "../app/lib/download-assets/build-zip.js";
import { crc32 } from "../app/lib/download-assets/zip.js";

const CDN = "https://cdn.shopify.com/s/files/1/0123/files/";

/** Reads a stored ZIP: [{ path, data }] from the central directory, checking every CRC. */
async function readZip(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50, "end of central directory");
  const count = view.getUint16(end + 10, true);
  let pointer = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  const entries = [];

  for (let i = 0; i < count; i++) {
    assert.equal(view.getUint32(pointer, true), 0x02014b50, "central directory header");
    const crc = view.getUint32(pointer + 16, true);
    const size = view.getUint32(pointer + 24, true);
    const nameLength = view.getUint16(pointer + 28, true);
    const offset = view.getUint32(pointer + 42, true);
    const path = decoder.decode(bytes.subarray(pointer + 46, pointer + 46 + nameLength));

    assert.equal(view.getUint32(offset, true), 0x04034b50, `local header of ${path}`);
    const localNameLength = view.getUint16(offset + 26, true);
    const start = offset + 30 + localNameLength;
    const data = bytes.subarray(start, start + size);
    assert.equal(zlibCrc32(data), crc, `CRC of ${path}`);

    entries.push({ path, data: decoder.decode(data) });
    pointer += 46 + nameLength;
  }
  return entries;
}

/** fetch() stand-in serving text bodies; a missing URL answers 404. */
function fakeFetch(files) {
  const requested = [];
  const impl = async (url) => {
    requested.push(url);
    const file = files[url];
    if (!file) return new Response("missing", { status: 404 });
    return new Response(file.body, { headers: { "content-type": file.type || "application/octet-stream" } });
  };
  return { impl, requested };
}

const asset = (name, type = "file", urls = [`${CDN}${name}`]) => ({ type, key: `files/${name}`, urls });

test("crc32 matches zlib", () => {
  const data = new TextEncoder().encode("The quick brown fox jumps over the lazy dog");
  assert.equal(crc32(data), zlibCrc32(data));
});

test("one product: files at the top level, image extension from the real format", async () => {
  const products = [{ id: "p1", title: "Pacifier", assets: [asset("photo.jpg", "image"), asset("Guide.pdf")] }];
  const { impl } = fakeFetch({
    [`${CDN}photo.jpg`]: { body: "webp-bytes", type: "image/webp" },
    [`${CDN}Guide.pdf`]: { body: "pdf-bytes", type: "application/pdf" },
  });
  const { blob, failed, files } = await buildAssetsZip(products, {
    sharedFolder: "Shared files",
    signal: new AbortController().signal,
    fetchImpl: impl,
  });

  assert.equal(failed, 0);
  assert.equal(files, 2);
  assert.deepEqual(await readZip(blob), [
    { path: "photo.webp", data: "webp-bytes" },
    { path: "Guide.pdf", data: "pdf-bytes" },
  ]);
});

test("several products: product folders, a shared folder, duplicates stored once", async () => {
  const products = [
    { id: "p1", title: "Pacifier / Rose", assets: [asset("a.jpg", "image"), asset("Guide.pdf")] },
    { id: "p2", title: "Pacifier / Rose", assets: [asset("b.jpg", "image"), asset("Guide.pdf"), asset("a-copy.jpg", "image")] },
    { id: "p3", title: "Empty", assets: [] },
  ];
  const progress = [];
  const { impl, requested } = fakeFetch({
    [`${CDN}a.jpg`]: { body: "AAA", type: "image/jpeg" },
    [`${CDN}b.jpg`]: { body: "BBB", type: "image/jpeg" },
    [`${CDN}Guide.pdf`]: { body: "GUIDE", type: "application/pdf" },
    // Same content as a.jpg, uploaded again under another name.
    [`${CDN}a-copy.jpg`]: { body: "AAA", type: "image/jpeg" },
  });
  const { blob, failed } = await buildAssetsZip(products, {
    sharedFolder: "Shared files",
    signal: new AbortController().signal,
    onProgress: (done, total) => progress.push(`${done}/${total}`),
    fetchImpl: impl,
  });

  assert.equal(failed, 0);
  assert.equal(requested.filter((url) => url.endsWith("Guide.pdf")).length, 1, "the shared PDF is fetched once");
  assert.deepEqual(progress, ["0/4", "1/4", "2/4", "3/4", "4/4"]);

  const paths = (await readZip(blob)).map((entry) => entry.path).sort();
  assert.deepEqual(paths, [
    "Pacifier - Rose (2)/b.jpg",
    "Shared files/Guide.pdf",
    "Shared files/a.jpg",
  ]);
});

test("falls back to the next URL and counts files that fail", async () => {
  const products = [
    { id: "p1", title: "One", assets: [asset("Guide.pdf", "file", [`${CDN}Guide.pdf`, "https://bibs.example/cdn/shop/files/Guide.pdf"])] },
    { id: "p2", title: "Two", assets: [asset("gone.pdf")] },
  ];
  const { impl } = fakeFetch({ "https://bibs.example/cdn/shop/files/Guide.pdf": { body: "GUIDE" } });
  const { blob, failed } = await buildAssetsZip(products, {
    sharedFolder: "Shared",
    signal: new AbortController().signal,
    fetchImpl: impl,
  });
  assert.equal(failed, 1);
  assert.deepEqual(await readZip(blob), [{ path: "One/Guide.pdf", data: "GUIDE" }]);
});

test("throws no_files without files, and error when every file fails", async () => {
  const signal = new AbortController().signal;
  await assert.rejects(
    buildAssetsZip([{ id: "p1", title: "x", assets: [] }], { sharedFolder: "S", signal, fetchImpl: fakeFetch({}).impl }),
    (error) => error instanceof DownloadError && error.code === "no_files",
  );
  await assert.rejects(
    buildAssetsZip([{ id: "p1", title: "x", assets: [asset("a.pdf")] }], { sharedFolder: "S", signal, fetchImpl: fakeFetch({}).impl }),
    (error) => error instanceof DownloadError && error.code === "error",
  );
});

test("collectAssets merges owners by key and skips broken entries", () => {
  const assets = collectAssets([
    { id: "p1", assets: [asset("a.pdf"), null, { key: "x", urls: [] }] },
    { id: "p2", assets: [asset("a.pdf"), asset("b.pdf")] },
  ]);
  assert.deepEqual(
    assets.map((a) => [a.name, [...a.owners]]),
    [
      ["a.pdf", ["p1", "p2"]],
      ["b.pdf", ["p2"]],
    ],
  );
});

test("names: sanitizing, decoding, extensions, folders, zip name", () => {
  assert.equal(sanitizeName(' a/b:c*?"<>| . '), "a-b-c-");
  assert.equal(sanitizeName(`${"x".repeat(130)}.pdf`).length, 120);
  assert.ok(sanitizeName(`${"x".repeat(130)}.pdf`).endsWith(".pdf"));
  assert.equal(fileNameFromUrl(`${CDN}Care%20guide.pdf?v=1`), "Care guide.pdf");
  assert.equal(withImageExtension("photo.jpeg", "image/jpeg"), "photo.jpeg");
  assert.equal(withImageExtension("photo.png", "image/avif"), "photo.avif");
  assert.equal(withImageExtension("Guide.pdf", "application/pdf"), "Guide.pdf");
  assert.deepEqual(
    [...productFolders([{ id: "1", title: "Shared files" }, { id: "2", title: "" }], "Shared files").values()],
    ["Shared files (2)", "2"],
  );
  assert.equal(zipNameForOrder("#1001"), "order-1001-assets");
  assert.equal(zipNameForOrder(""), "order-assets");
  assert.equal(format("Products: [products] · Files: [files] [other]", { products: 2, files: 5 }), "Products: 2 · Files: 5 [other]");
});
