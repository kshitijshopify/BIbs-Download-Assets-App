# Order download assets

“Download images & files” for orders in customer accounts. Two targets:

- **Order action button** (`customer-account.order.action.menu-item.render`, main): next to
  “Buy again” on the order list and the order page. Static target, so it appears without
  being placed in the editor.
- **Order page block** (`customer-account.order-status.block.render`, optional backup):
  shown only where the merchant places it in the checkout and accounts editor. Remove it
  there if the order action button is enough.

Where the products come from:

- Order action button: the Customer Account API, in this order
  1. `order(id:)`, for orders the customer placed themselves;
  2. for B2B, `customer.companyContacts`: the order in `company.orders` (main contacts see
     every company order) or in `locations.orders`, found with `query: "id:<order id>"`,
     then its line items through `company(id:)` / `companyLocation(id:)`.
  Scopes: `customer_read_orders`, `customer_read_customers`, `customer_read_companies`.
  If nothing is found, the console says how many contacts and locations were searched.
- Order page block: `shopify.lines`, the lines of the order on the page.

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
