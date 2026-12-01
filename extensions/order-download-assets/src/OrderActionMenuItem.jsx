/* eslint-disable react/prop-types */
import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { appUrl, buildDownloadUrl, loadOrderProducts } from "./download-link.js";

/**
 * "Download images & files" in the order action menu (order list and order page),
 * next to "Buy again".
 *
 * Products come from the Customer Account API: the customer's own order, or for B2B a
 * company / company location order (download-link.js → loadOrderProducts).
 *
 * The button links straight to the app's download page, which opens in a new tab and
 * starts the ZIP download right away. The link carries a session token, which Shopify
 * issues for five minutes, so it is refreshed every minute.
 */
const REFRESH_MS = 60 * 1000;

export default async () => {
  const baseUrl = appUrl();
  if (!baseUrl) {
    console.error("[order-download-assets] APP_URL is not set, so there is no download link.");
    return;
  }

  // Shopify asks order action extensions to load their data before the first render.
  let order;
  try {
    order = await loadOrderProducts(shopify.orderId);
  } catch (error) {
    console.error(`[order-download-assets] Could not load the order: ${(error && error.message) || error}`);
    return;
  }
  if (order.productIds.length === 0) {
    console.warn(`[order-download-assets] No products found in order ${shopify.orderId}, so no button.`);
    return;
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
