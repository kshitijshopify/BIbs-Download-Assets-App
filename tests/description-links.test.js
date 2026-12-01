/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { fileLinksFromHtml } from "../app/lib/download-assets/description-links.js";

test("returns Shopify file links and skips everything else", () => {
  const html = `
    <p>Assembly instructions: <a href="https://cdn.shopify.com/s/files/1/0123/4567/files/Assembly_Instructions.pdf?v=12">Download PDF</a></p>
    <p><a href="/cdn/shop/files/Care%20guide.pdf">Care guide</a></p>
    <p><a href="//bibs.example/cdn/shop/files/Spec.pdf?v=3&amp;x=1">Spec</a></p>
    <p><a href="/pages/contact">Contact</a> <a href="mailto:a@b.c">Mail</a> <a href="#top">Top</a></p>
    <p><a href="https://example.com/file.pdf">Other site</a></p>
    <p><a href="/cdn/shop/files/no-extension">No extension</a></p>
    <img src="https://cdn.shopify.com/s/files/1/0123/4567/files/inline.jpg">
  `;
  assert.deepEqual(fileLinksFromHtml(html), [
    "https://cdn.shopify.com/s/files/1/0123/4567/files/Assembly_Instructions.pdf?v=12",
    "/cdn/shop/files/Care%20guide.pdf",
    "//bibs.example/cdn/shop/files/Spec.pdf?v=3&x=1",
  ]);
});

test("returns a file linked twice (on different domains) once", () => {
  const html = `
    <a href="https://cdn.shopify.com/s/files/1/0123/4567/files/Guide.pdf">A</a>
    <a href="/cdn/shop/files/Guide.pdf?v=2">B</a>
  `;
  assert.deepEqual(fileLinksFromHtml(html), ["https://cdn.shopify.com/s/files/1/0123/4567/files/Guide.pdf"]);
});

test("handles empty and missing descriptions", () => {
  assert.deepEqual(fileLinksFromHtml(""), []);
  assert.deepEqual(fileLinksFromHtml(null), []);
});
