/* eslint-disable react/prop-types */
import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { appUrl, buildDownloadUrl, productIdsFromLines } from "./download-link.js";

/**
 * "Download images & files" block on the order page (customer-account.order-status.block.render).
 *
 * The products come from shopify.lines, the lines of the order the customer is looking
 * at. Shopify provides them for every order the customer may see, including B2B orders
 * that another contact or staff placed for the company location (the Customer Account
 * API's order(id:) query returns null for those).
 *
 * The button links straight to the app's download page, which opens in a new tab and
 * starts the ZIP download right away. The link carries a session token, which Shopify
 * issues for five minutes, so it is refreshed every minute.
 */
const REFRESH_MS = 60 * 1000;

export default async () => {
  if (!appUrl()) {
    console.error("[order-download-assets] APP_URL is not set, so there is no download link.");
    return;
  }
  render(<DownloadAssetsBlock />, document.body);
};

async function createHref(baseUrl, productIds, orderName, orderId) {
  const token = await shopify.sessionToken.get();
  const language = shopify.localization.extensionLanguage.value;
  return buildDownloadUrl(baseUrl, {
    token,
    productIds,
    orderId,
    orderName,
    locale: language && language.isoCode,
  });
}

function DownloadAssetsBlock() {
  const baseUrl = appUrl();
  const lines = shopify.lines.value;
  const order = shopify.order.value;
  const orderName = (order && order.name) || "";
  const orderId = (order && order.id) || "";
  const productIds = useMemo(() => productIdsFromLines(lines), [lines]);
  const [href, setHref] = useState("");

  useEffect(() => {
    if (productIds.length === 0) {
      console.warn("[order-download-assets] This order has no products (deleted), so no button.");
      return undefined;
    }

    let active = true;
    const refresh = () =>
      createHref(baseUrl, productIds, orderName, orderId)
        .then((value) => active && setHref(value))
        .catch((error) =>
          console.warn(`[order-download-assets] Could not create the download link: ${(error && error.message) || error}`),
        );

    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [baseUrl, productIds, orderName, orderId]);

  if (!href) return null;

  return (
    <s-section>
      <s-button href={href} target="_blank">
        {shopify.i18n.translate("button")}
      </s-button>
    </s-section>
  );
}
