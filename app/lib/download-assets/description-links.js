/**
 * Files linked in a product description, such as
 * <a href="https://cdn.shopify.com/s/files/1/.../files/Assembly_Instructions.pdf">Download PDF</a>.
 *
 * Port of the theme snippet download-assets-file-links.liquid: only links to files
 * uploaded to Shopify (Content > Files) count, i.e. cdn.shopify.com/s/files/... or
 * /cdn/shop/files/...; links to pages, other sites and <img src> are skipped.
 * A file linked more than once is returned once.
 *
 * @param {string} html
 * @returns {string[]} the raw href values (absolute, protocol-relative or root-relative)
 */
export function fileLinksFromHtml(html) {
  const links = [];
  const seen = new Set();
  const parts = String(html || "").split(/href\s*=\s*"/i);

  for (const part of parts.slice(1)) {
    const url = part.split('"')[0].replace(/&amp;/g, "&").trim().replace(/ /g, "%20");

    // Absolute (https://, //) or root-relative links only; skips mailto:, javascript:, #anchors.
    if (!/^https?:/i.test(url) && !url.startsWith("/")) continue;

    const filePath = url.split("?")[0].split("#")[0];
    if (!filePath.includes("cdn.shopify.com/s/files/") && !filePath.includes("/cdn/shop/files/")) continue;

    const fileName = filePath.split("/").pop();
    if (!fileName || !fileName.includes(".")) continue;

    const key = filePath.split("/files/").pop();
    if (seen.has(key)) continue;
    seen.add(key);
    links.push(url);
  }
  return links;
}
