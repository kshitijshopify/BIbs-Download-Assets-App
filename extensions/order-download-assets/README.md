# Order download assets

Adds “Download images & files” to the order action menu in customer accounts (order list
and order page). Target: `customer-account.order.action.menu-item.render`, a static
target, so the button shows up without being placed in the editor.

How it works:

1. Before the first render, `src/download-link.js` reads the order's line items from the
   Customer Account API (`customer_read_orders`) and collects the product IDs.
   `order(id:)` only returns orders the customer placed; a B2B order placed for their
   company location (by another contact or staff) is found through
   `customer.companyContacts.locations.orders` (`customer_read_customers`,
   `customer_read_companies`).
2. The button links to `<APP_URL>/download?t=<session token>&p=<product ids>&o=<order>&l=<language>`
   and opens it in a new tab. The session token lasts five minutes, so the link is
   refreshed every minute.
3. The app's `/download` page (`app/routes/download`) checks the token, loads the products
   from the Admin API and builds the ZIP in the browser, straight from Shopify's CDN.

`APP_URL` is replaced by Shopify CLI at build time: `shopify app dev` uses the tunnel URL.
For `shopify app deploy`, set `APP_URL` in the environment or in the app's `.env` file,
otherwise the button is not shown.

Labels come from the theme locales (`download_assets.button`); see `locales/`.
