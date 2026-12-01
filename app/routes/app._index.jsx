/* global process */
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate, unauthenticated } from "../shopify.server";
import prisma from "../db.server";
import { missingRenderDisk } from "../database-url.js";
import { createAdminGraphql, loadDownloadProducts } from "../lib/download-assets/products.server";
import { describeError, errorReason } from "../lib/download-assets/error-reason";

// Opening the app once stores the shop's offline session, which the customer-facing
// /download page needs to read products (unauthenticated.admin).
export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const offlineSession = await prisma.session.findFirst({
    where: { shop: session.shop, isOnline: false },
    select: { scope: true },
  });

  // Scopes in shopify.app.toml (SCOPES on Render) that the store has not granted yet.
  const granted = new Set(
    String(offlineSession?.scope || session.scope || "")
      .split(",")
      .map((scope) => scope.trim())
      .filter(Boolean),
  );
  const missingScopes = String(process.env.SCOPES || "")
    .split(",")
    .map((scope) => scope.trim())
    .filter((scope) => scope && !granted.has(scope) && !granted.has(scope.replace(/^read_/, "write_")));

  return {
    shop: session.shop,
    sessionStored: Boolean(offlineSession),
    diskMissing: missingRenderDisk(process.env),
    missingScopes,
    selfTest: offlineSession ? await runSelfTest(session.shop) : [],
  };
};

/**
 * Runs the Admin API calls of the customer download page with the same stored access
 * (unauthenticated.admin), so a failure shows here with Shopify's message instead of
 * only in the server logs.
 */
async function runSelfTest(shop) {
  const results = [];
  const step = async (label, run) => {
    try {
      const note = await run();
      results.push({ label, ok: true, note: note || "" });
      return true;
    } catch (error) {
      console.error(`[self-test] ${label} failed for ${shop}: ${describeError(error)}`, error);
      results.push({ label, ok: false, note: `${errorReason(error)}: ${describeError(error)}` });
      return false;
    }
  };

  let graphql;
  const connected = await step("Stored access", async () => {
    const { admin } = await unauthenticated.admin(shop);
    graphql = createAdminGraphql(admin);
  });
  if (!connected) return results;

  let productId = null;
  const productsOk = await step("Read products", async () => {
    const data = await graphql(`#graphql
      query DownloadAssetsSelfTestProducts {
        products(first: 1) {
          nodes {
            id
            title
          }
        }
      }`);
    productId = data?.products?.nodes?.[0]?.id || null;
    return productId ? `first product: ${data.products.nodes[0].title}` : "no products";
  });

  if (productsOk && productId) {
    await step("Read images & files (download page query)", async () => {
      const [product] = await loadDownloadProducts(graphql, [productId], { shop });
      return product ? `${product.assets.length} file(s)` : "product not returned";
    });
  }

  await step("Read orders (B2B order lookup)", async () => {
    const data = await graphql(`#graphql
      query DownloadAssetsSelfTestOrders {
        orders(first: 1, reverse: true) {
          nodes {
            name
          }
        }
      }`);
    return data?.orders?.nodes?.[0]?.name ? `newest order: ${data.orders.nodes[0].name}` : "no orders in the last 60 days";
  });

  return results;
}

export default function Index() {
  const { shop, sessionStored, diskMissing, missingScopes, selfTest } = useLoaderData();

  return (
    <s-page heading="Download images & files">
      <s-section heading="Status">
        {sessionStored ? (
          <s-banner tone="success">
            The app has stored access for {shop}. The self-test below shows whether the download page can use it.
          </s-banner>
        ) : (
          <s-banner tone="critical">
            The app has no stored access for {shop} yet, so customer downloads fail (code no_session). Reload
            this page; if it stays, reinstall the app.
          </s-banner>
        )}
        {missingScopes.length > 0 ? (
          <s-banner tone="warning">
            Permissions not granted on this store yet: {missingScopes.join(", ")}. Downloads that need them fail
            (code admin_scope). Approve the app&apos;s updated permissions in the Shopify admin (Settings → Apps →
            bibs-download-asset-app), then reload this page.
          </s-banner>
        ) : null}
        {diskMissing ? (
          <s-banner tone="warning">
            The database is not on the Render disk (/var/data). Every deploy or restart deletes the stored access,
            and customer downloads fail until this page is opened again. Attach a disk with mount path /var/data
            to the Render web service.
          </s-banner>
        ) : null}
      </s-section>

      {selfTest.length > 0 ? (
        <s-section heading="Self-test (what the customer download page can read)">
          <s-unordered-list>
            {selfTest.map((result) => (
              <s-list-item key={result.label}>
                <s-text type="strong">{result.ok ? "OK" : "FAILED"}</s-text> · {result.label}
                {result.note ? ` · ${result.note}` : ""}
              </s-list-item>
            ))}
          </s-unordered-list>
        </s-section>
      ) : null}

      <s-section heading="What customers see">
        <s-paragraph>
          In customer accounts, every order gets a “Download images & files” button next to “Buy again”, on the
          order list and on the order page, including B2B orders of the customer&apos;s company. One click opens a
          new tab that downloads a ZIP with the images and files of all products in the order.
        </s-paragraph>
        <s-paragraph>
          Optional: the same button as a block on the order page (checkout and accounts editor → Order status →
          Add app block → “Order download assets”). Not needed when the button next to “Buy again” shows.
        </s-paragraph>
        <s-paragraph>
          The tab lists the products too, so customers can untick products and download again, for example
          when an order is too large for one ZIP.
        </s-paragraph>
      </s-section>

      <s-section heading="What goes into the ZIP">
        <s-unordered-list>
          <s-list-item>All product images (original size).</s-list-item>
          <s-list-item>
            Files in the product metafield <s-text type="strong">custom.download_files</s-text> (images, videos and
            documents such as PDFs).
          </s-list-item>
          <s-list-item>Files uploaded to Shopify and linked in the product description.</s-list-item>
        </s-unordered-list>
        <s-paragraph>
          This is the same content as the download button on the product and cart pages of the theme. Each product
          gets its own folder; files used by several products go into one shared folder.
        </s-paragraph>
      </s-section>
    </s-page>
  );
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
