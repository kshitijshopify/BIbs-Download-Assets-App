import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";

// Opening the app once stores the shop's offline session, which the customer-facing
// /download page needs to read products (unauthenticated.admin).
export const loader = async ({ request }) => {
  await authenticate.admin(request);
  return null;
};

export default function Index() {
  return (
    <s-page heading="Download images & files">
      <s-section heading="What customers see">
        <s-paragraph>
          In customer accounts, the order page gets a “Download images & files” button. One click opens a new
          tab that downloads a ZIP with the images and files of all products in the order. It works for B2B
          orders placed for a company location too.
        </s-paragraph>
        <s-paragraph>
          Setup, once: Online Store → Themes → Customize → Checkout and accounts editor → Order status page →
          Add app block → “Order download assets” → Save.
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
