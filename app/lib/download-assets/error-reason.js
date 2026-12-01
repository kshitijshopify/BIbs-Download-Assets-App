/**
 * A short code for the download page's error message, so a failed download can be told
 * apart without the server logs:
 * - no_session: the app has no session for the shop (open the app once in the Shopify
 *   admin; on Render the /var/data disk must be attached, or sessions go on every deploy)
 * - admin_auth: the Admin API refused the stored access token (HTTP 401/403)
 * - admin_scope: the Admin API refused access to a field (scope or protected customer
 *   data not granted on the store)
 * - admin_api: any other Admin API or network error
 */
export function errorReason(error) {
  const text = `${error?.name || ""} ${error?.message || ""} ${graphqlMessages(error).join(" ")}`;
  if (/SessionNotFound|could not find a session/i.test(text)) return "no_session";
  const status = error?.response?.code ?? error?.response?.status;
  if (status === 401 || status === 403) return "admin_auth";
  if (/access denied|not approved|scope|protected customer data/i.test(text)) return "admin_scope";
  return "admin_api";
}

/**
 * The error as one short line for the download page and the logs: HTTP status and
 * Shopify's own messages, without access tokens.
 */
export function describeError(error) {
  if (!error) return "";
  const parts = [];
  const status = error?.response?.code ?? error?.response?.status;
  if (status) parts.push(`HTTP ${status}${error.response.statusText ? ` ${error.response.statusText}` : ""}`);
  const messages = graphqlMessages(error);
  parts.push(...(messages.length ? messages : [error.message || String(error)]));
  return parts
    .join(" | ")
    .replace(/shp(at|ca|ss|pa|ua)_[A-Za-z0-9]+/g, "[token]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/**
 * The body of a failed Admin API response (401/403/5xx). Shopify's GraphQL client does not
 * read it, so its message (for example why a token was refused) is otherwise lost.
 */
export async function readErrorBody(error) {
  const response =
    error?.response?.body?.errors?.response ?? error?.body?.errors?.response ?? error?.response?.body?.response;
  if (!response || typeof response.text !== "function" || response.bodyUsed) return "";
  try {
    const text = await response.text();
    return text
      .replace(/shp(at|ca|ss|pa|ua)_[A-Za-z0-9]+/g, "[token]")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 300);
  } catch {
    return "";
  }
}

/** describeError plus the response body, for the page and the logs. */
export async function describeErrorWithBody(error) {
  const body = await readErrorBody(error);
  const text = describeError(error);
  return body ? `${text} | body: ${body}`.slice(0, 600) : text;
}

function graphqlMessages(error) {
  const list = error?.body?.errors?.graphQLErrors ?? error?.body?.errors;
  return Array.isArray(list) ? list.map((item) => item?.message).filter(Boolean) : [];
}
