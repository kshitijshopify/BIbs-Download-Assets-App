/* eslint-disable react/prop-types */
import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { appUrl, buildDownloadUrl, loadOrderProducts } from "./download-link.js";

/**
 * "Download images & files" in the order action menu (order list and order page),
 * next to "Buy again".
 *
 * Shopify renders this target only for orders the customer may see, so the button is
 * shown for every one of them:
 * - when the Customer Account API returns the order (own orders, and B2B orders it
 *   finds in the customer's company or locations), the link carries the product IDs;
 * - otherwise it carries only the order ID, and the app reads the products with the
 *   Admin API after checking that the customer is the order's customer or a contact of
 *   its company.
 *
 * The link opens the app's download page in a new tab, which starts the ZIP download.
 * It carries a session token, which Shopify issues for five minutes, so it is
 * refreshed every minute.
 */
const REFRESH_MS = 60 * 1000;

export default async () => {
  const baseUrl = appUrl();
  if (!baseUrl) {
    console.error("[order-download-assets] APP_URL is not set, so there is no download link.");
    return;
  }

  // Shopify asks order action extensions to load their data before the first render.
  let order = { name: "", productIds: [] };
  try {
    order = await loadOrderProducts(shopify.orderId);
  } catch (error) {
    console.warn(`[order-download-assets] Could not read the order: ${(error && error.message) || error}`);
  }
  if (order.productIds.length === 0) {
    console.info(`[order-download-assets] Order ${shopify.orderId}: the app reads its products when the button is clicked.`);
  }

  let href;
  try {
    href = await createHref(baseUrl, order);
  } catch (error) {
    console.error(`[order-download-assets] Could not create the download link: ${(error && error.message) || error}`);
    return;
  }

  render(<DownloadButton baseUrl={baseUrl} order={order} initialHref={href} />, document.body);
};

async function createHref(baseUrl, order) {
  const token = await shopify.sessionToken.get();
  const language = shopify.localization.extensionLanguage.value;
  return buildDownloadUrl(baseUrl, {
    token,
    productIds: order.productIds,
    orderId: shopify.orderId,
    orderName: order.name,
    locale: language && language.isoCode,
  });
}

function DownloadButton({ baseUrl, order, initialHref }) {
  const [href, setHref] = useState(initialHref);

  useEffect(() => {
    const timer = setInterval(() => {
      createHref(baseUrl, order)
        .then(setHref)
        .catch((error) => console.warn("[order-download-assets] Could not refresh the download link.", error));
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [baseUrl, order]);

  return (
    <s-button href={href} target="_blank">
      {shopify.i18n.translate("button")}
    </s-button>
  );
}
