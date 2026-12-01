# Order download assets

Adds a “Download images & files” button to the order page in customer accounts.
Target: `customer-account.order-status.block.render`, a block target, so the merchant
places it once: checkout and accounts editor → Order status page → Add app block →
“Order download assets” → Save.

How it works:

1. The products come from `shopify.lines`, the lines of the order the customer is
   looking at. Shopify provides them for every order the customer may see, including
   B2B orders placed for their company location by another contact or by staff.
   (The Customer Account API's `order(id:)` returns null for those, which is why the
   earlier order action menu version showed no button for B2B orders.)
2. The button links to `<APP_URL>/download?t=<session token>&p=<product ids>&o=<order>&l=<language>`
   and opens it in a new tab. The session token lasts five minutes, so the link is
   refreshed every minute.
3. The app's `/download` page (`app/routes/download`) checks the token, loads the products
   from the Admin API and builds the ZIP in the browser, straight from Shopify's CDN.

`APP_URL` is replaced by Shopify CLI at build time: `shopify app dev` uses the tunnel URL,
and `npm run deploy` (scripts/deploy.mjs) passes the production URL. A bare
`shopify app deploy` has no APP_URL, and the button is not shown.

Labels come from the theme locales (`download_assets.button`); see `locales/`.
