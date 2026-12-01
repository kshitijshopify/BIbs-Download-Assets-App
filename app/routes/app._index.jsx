/* global process */
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate, unauthenticated } from "../shopify.server";
import prisma from "../db.server";
import { missingRenderDisk } from "../database-url.js";
import { createAdminGraphql, loadDownloadProducts } from "../lib/download-assets/products.server";
import { describeErrorWithBody, errorReason } from "../lib/download-assets/error-reason";

const SELF_TEST_PRODUCTS = `#graphql
  query DownloadAssetsSelfTestProducts {
    products(first: 1) {
      nodes {
        id
        title
      }
    }
  }`;

// Opening the app stores the shop's offline session, which the customer-facing /download
// page needs to read products (unauthenticated.admin). The setup checks below only go to
// the server console (Render logs), not to the page.
export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  // Not awaited: the page does not wait for the checks.
  logSetupChecks(session).catch((error) => console.error("[setup-check] failed", error));
  return null;
};

async function logSetupChecks(session) {
  const shop = session.shop;
  const offlineSession = await prisma.session.findFirst({
    where: { shop, isOnline: false },
    select: { scope: true },
  });

  if (!offlineSession) {
    console.warn(`[setup-check] ${shop}: no stored offline access, so customer downloads fail (no_session).`);
    return;
  }

  // Scopes in SCOPES (shopify.app.toml) that the store has not granted yet.
  const granted = new Set(String(offlineSession.scope || "").split(",").map((scope) => scope.trim()));
  const missingScopes = String(process.env.SCOPES || "")
    .split(",")
    .map((scope) => scope.trim())
    .filter((scope) => scope && !granted.has(scope) && !granted.has(scope.replace(/^read_/, "write_")));
  if (missingScopes.length > 0) {
    console.warn(`[setup-check] ${shop}: permissions not granted yet: ${missingScopes.join(", ")}`);
  }

  if (missingRenderDisk(process.env)) {
    console.warn(
      `[setup-check] The database is not on the Render disk (/var/data): every deploy or restart deletes ` +
        `the stored access, and customer downloads fail until the app is opened in the admin again.`,
    );
  }

  // The Admin API calls of the download page, with the same stored access.
  const step = async (label, run) => {
    try {
      const note = await run();
      console.log(`[setup-check] ${shop}: OK ${label}${note ? ` (${note})` : ""}`);
      return true;
    } catch (error) {
      console.error(`[setup-check] ${shop}: FAILED ${label}: ${errorReason(error)}: ${await describeErrorWithBody(error)}`);
      return false;
    }
  };

  let graphql;
  const connected = await step("stored access", async () => {
    const { admin } = await unauthenticated.admin(shop);
    graphql = createAdminGraphql(admin);
  });
  if (!connected) return;

  let productId = null;
  const productsOk = await step("read products", async () => {
    const data = await graphql(SELF_TEST_PRODUCTS);
    productId = data?.products?.nodes?.[0]?.id || null;
    return productId ? data.products.nodes[0].title : "no products";
  });
  if (productsOk && productId) {
    await step("read images & files", async () => {
      const [product] = await loadDownloadProducts(graphql, [productId], { shop });
      return product ? `${product.assets.length} file(s)` : "product not returned";
    });
  }
  await step("read orders", async () => {
    const data = await graphql(`#graphql
      query DownloadAssetsSelfTestOrders {
        orders(first: 1, reverse: true) {
          nodes {
            name
          }
        }
      }`);
    return data?.orders?.nodes?.[0]?.name || "no orders in the last 60 days";
  });
}

export default function Index() {
  return (
    <s-page heading="Download images & files">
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
