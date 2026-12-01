# Order download assets

“Download images & files” for orders in customer accounts. Two targets:

- **Order action button** (`customer-account.order.action.menu-item.render`, main): next to
  “Buy again” on the order list and the order page. Static target, so it appears without
  being placed in the editor.
- **Order page block** (`customer-account.order-status.block.render`, optional backup):
  shown only where the merchant places it in the checkout and accounts editor. Remove it
  there if the order action button is enough.

Where the products come from:

- Order action button: shown for **every** order Shopify renders it on (only orders the
  customer may see). It first tries the Customer Account API:
  1. `order(id:)`, for orders the customer placed themselves;
  2. for B2B, `customer.companyContacts`: the order in `company.orders` or
     `locations.orders` (`query: "id:<order id>"`, then a scan of the newest 100 orders).
  When found, the link carries the product IDs (`p`). When not, it carries only the order
  ID (`oid`), and the app's `/download` page reads the order with the Admin API after
  checking that the customer (session token `sub`) is the order's customer or a contact
  of its company (`app/lib/download-assets/order-products.server.js`).
- Order page block: `shopify.lines`, the lines of the order on the page.

Scopes: `customer_read_orders`, `customer_read_customers`, `customer_read_companies`
(extension) and `read_orders`, `read_customers`, `read_companies` (app). Orders older than
60 days read by the app also need `read_all_orders`, which Shopify approves on request.

The button links to `<APP_URL>/download?t=<session token>&p=<product ids>&o=<order>&l=<language>`
and opens it in a new tab. The session token lasts five minutes, so the link is refreshed
every minute. The app's `/download` page (`app/routes/download`) checks the token, loads the
products from the Admin API and builds the ZIP in the browser, straight from Shopify's CDN.
On failure it shows a code: `no_session` (open the app once in the shop's admin),
`admin_scope`, `admin_api`, or `files` (no file could be fetched).

`APP_URL` is replaced by Shopify CLI at build time: `shopify app dev` uses the tunnel URL,
and `npm run deploy` (scripts/deploy.mjs) passes the production URL. A bare
`shopify app deploy` has no APP_URL, and no button is shown.

Labels come from the theme locales (`download_assets.button`); see `locales/`.
