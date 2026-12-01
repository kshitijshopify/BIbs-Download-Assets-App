/**
 * A short code for the download page's error message, so support can tell a failed
 * download apart without the server logs:
 * - no_session: the app has no session for the shop (open the app once in the Shopify
 *   admin; on Render the /var/data disk must be attached, or sessions go on every deploy)
 * - admin_scope: the Admin API refused access (a scope is not granted on the store)
 * - admin_api: any other Admin API or network error
 */
export function errorReason(error) {
  const text = `${error?.name || ""} ${error?.message || ""}`;
  if (/SessionNotFound|could not find a session/i.test(text)) return "no_session";
  if (/access denied|scope/i.test(text)) return "admin_scope";
  return "admin_api";
}
