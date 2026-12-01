/* eslint-disable react/prop-types */
/* global process */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { data, useLoaderData } from "react-router";
import { unauthenticated } from "../../shopify.server";
import { getStrings } from "../../lib/download-assets/strings.server";
import { TokenError, verifyCustomerSessionToken } from "../../lib/download-assets/session-token.server";
import { createAdminGraphql, loadDownloadProducts } from "../../lib/download-assets/products.server";
import { MAX_PRODUCTS, decodeProductIds } from "../../lib/download-assets/product-ids";
import { describeError, describeErrorWithBody, errorReason } from "../../lib/download-assets/error-reason";
import {
  OrderAccessError,
  loadOrderProductsForCustomer,
  orderGidFromParam,
} from "../../lib/download-assets/order-products.server";
import {
  DownloadError,
  buildAssetsZip,
  collectAssets,
  format,
  sanitizeName,
  saveBlob,
  zipNameForOrder,
} from "../../lib/download-assets/build-zip";
import styles from "./styles.module.css";

/**
 * /download?t=<session token>&p=<product ids>&oid=<order id>&o=<order name>&l=<language>
 *
 * Opened in a new tab by the "Download images & files" order action in customer
 * accounts (extensions/order-download-assets). The loader checks the customer's
 * session token and loads the order's products from the Admin API; the page then
 * builds the ZIP in the browser straight from Shopify's CDN, the same way the theme
 * does on the product and cart pages, and starts the download right away.
 *
 * The product IDs come with the link when the extension could read the order. When it
 * could not (B2B orders placed by another contact or staff), the link carries only the
 * order ID, and the products are read here after checking that the customer may see
 * the order (order-products.server.js).
 */

const PAGE_HEADERS = {
  "Cache-Control": "no-store",
  // The link carries a session token: keep it out of Referer headers and search engines.
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};

export const loader = async ({ request }) => {
  const url = new URL(request.url);
  const { locale, strings } = getStrings(url.searchParams.get("l"));
  let orderName = (url.searchParams.get("o") || "").slice(0, 40);
  const base = { locale, strings, orderName, zipName: zipNameForOrder(orderName) };

  let shop;
  let customerId;
  try {
    ({ shop, customerId } = verifyCustomerSessionToken(url.searchParams.get("t"), {
      apiKey: process.env.SHOPIFY_API_KEY || "",
      apiSecret: process.env.SHOPIFY_API_SECRET || "",
    }));
  } catch (error) {
    if (!(error instanceof TokenError)) throw error;
    return data(
      { ...base, state: error.code },
      { status: error.code === "expired" ? 410 : 401, headers: PAGE_HEADERS },
    );
  }

  let productIds = decodeProductIds(url.searchParams.get("p"));
  const orderId = orderGidFromParam(url.searchParams.get("oid"));
  if (productIds.length === 0 && !orderId) {
    return data({ ...base, state: "ready", products: [] }, { headers: PAGE_HEADERS });
  }

  try {
    const { admin } = await unauthenticated.admin(shop);
    const graphql = createAdminGraphql(admin);

    if (productIds.length === 0) {
      const order = await loadOrderProductsForCustomer(graphql, { orderId, customerId, maxProducts: MAX_PRODUCTS });
      productIds = order.productIds;
      orderName = orderName || order.name;
    }

    const products = await loadDownloadProducts(graphql, productIds, { shop });
    return data(
      { ...base, orderName, zipName: zipNameForOrder(orderName), state: "ready", products },
      { headers: PAGE_HEADERS },
    );
  } catch (error) {
    const reason = error instanceof OrderAccessError ? error.code : errorReason(error);
    const detail = error instanceof OrderAccessError ? "" : await describeErrorWithBody(error);
    console.error(
      `[download] Could not load the products for ${shop} (${reason}).` +
        (reason === "no_session"
          ? " The app has no session for this shop: open the app once in the shop's Shopify admin" +
            " (and check that the Render disk at /var/data is attached, or sessions are lost on every deploy)."
          : "") +
        (reason === "order_not_found"
          ? " Orders older than 60 days need the read_all_orders scope (Shopify approval for Partner apps)."
          : "") +
        ` Details: ${detail || describeError(error)}`,
      error,
    );
    return data({ ...base, state: "error", reason, detail }, { status: 502, headers: PAGE_HEADERS });
  }
};

export const headers = ({ loaderHeaders }) => loaderHeaders;

export const meta = ({ data: loaderData }) => [
  { title: loaderData?.strings?.button || "Download" },
  { name: "referrer", content: "no-referrer" },
  { name: "robots", content: "noindex, nofollow" },
  { name: "color-scheme", content: "light" },
];

export default function DownloadPage() {
  const { state, reason, detail, locale, strings, orderName, zipName, products } = useLoaderData();

  return (
    <main className={styles.backdrop} lang={locale}>
      <section className={styles.dialog} aria-labelledby="download-assets-heading">
        <header className={styles.header}>
          <span className={styles.headerIcon} aria-hidden="true">
            <DownloadIcon />
          </span>
          <div className={styles.headerText}>
            <h1 id="download-assets-heading" className={styles.heading}>
              {strings.button}
            </h1>
            {orderName ? <p className={styles.order}>{orderName}</p> : null}
          </div>
        </header>

        {state === "ready" ? (
          <ProductDownload strings={strings} products={products} zipName={zipName} />
        ) : (
          <div className={styles.body}>
            <Notice tone="critical" code={reason} detail={detail}>
              {strings[state] || strings.error}
            </Notice>
          </div>
        )}
      </section>
    </main>
  );
}

function ProductDownload({ strings, products, zipName }) {
  const counts = useMemo(
    () => new Map(products.map((product) => [product.id, collectAssets([product]).length])),
    [products],
  );
  const downloadable = useMemo(() => products.filter((product) => counts.get(product.id) > 0), [products, counts]);

  const [selected, setSelected] = useState(() => new Set(downloadable.map((product) => product.id)));
  // idle → working → done | error
  const [phase, setPhase] = useState("idle");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [notice, setNotice] = useState(null);
  const controllerRef = useRef(null);
  const startedRef = useRef(false);
  const selectAllRef = useRef(null);

  const busy = phase === "working";
  const selectedProducts = useMemo(
    () => products.filter((product) => selected.has(product.id)),
    [products, selected],
  );
  const selectedFiles = useMemo(() => collectAssets(selectedProducts).length, [selectedProducts]);
  const allSelected = downloadable.length > 0 && selectedProducts.length === downloadable.length;
  const someSelected = selectedProducts.length > 0 && !allSelected;

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected;
  }, [someSelected]);

  const download = useCallback(
    async (list) => {
      if (controllerRef.current || list.length === 0) return;

      const controller = new AbortController();
      controllerRef.current = controller;
      setPhase("working");
      setNotice(null);
      setProgress({ done: 0, total: 0 });

      try {
        const { blob, failed } = await buildAssetsZip(list, {
          sharedFolder: sanitizeName(strings.shared_folder) || "Shared",
          signal: controller.signal,
          onProgress: (done, total) => setProgress({ done, total }),
        });
        if (controller.signal.aborted) return;

        saveBlob(blob, `${zipName}.zip`);
        setPhase("done");
        setNotice(
          failed > 0
            ? { tone: "warning", text: `${strings.done} ${format(strings.partial, { count: failed })}` }
            : { tone: "success", text: strings.done },
        );
      } catch (error) {
        const cancelled = controller.signal.aborted && !(error instanceof DownloadError);
        controller.abort();
        if (cancelled) {
          setPhase("idle");
        } else {
          if (!(error instanceof DownloadError)) console.error("[download-assets]", error);
          setPhase("error");
          setNotice({
            tone: "critical",
            text: (error instanceof DownloadError && strings[error.code]) || strings.error,
            // "files": none of the files could be fetched (see the browser console for the URLs).
            code: error instanceof DownloadError ? (error.code === "error" ? "files" : null) : "browser",
          });
        }
      } finally {
        if (controllerRef.current === controller) controllerRef.current = null;
      }
    },
    [strings, zipName],
  );

  // One click in the order: the download starts as soon as the page opens.
  // The ref keeps React's development double-run of effects from starting it twice.
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    if (downloadable.length > 0) download(downloadable);
  }, [download, downloadable]);

  useEffect(() => {
    const abort = () => controllerRef.current?.abort();
    window.addEventListener("pagehide", abort);
    return () => window.removeEventListener("pagehide", abort);
  }, []);

  const toggle = (id) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(downloadable.map((product) => product.id)));

  if (downloadable.length === 0) {
    return (
      <div className={styles.body}>
        <Notice tone="info">{strings.no_files}</Notice>
      </div>
    );
  }

  const percent = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <>
      <div className={styles.body}>
        <p className={styles.intro}>{strings.intro}</p>

        <div className={styles.listBox}>
          <label className={styles.selectAll}>
            <input
              ref={selectAllRef}
              type="checkbox"
              className={styles.checkbox}
              checked={allSelected}
              disabled={busy}
              onChange={toggleAll}
            />
            <span>{strings.select_all}</span>
          </label>

          <ul className={styles.list}>
            {products.map((product) => {
              const count = counts.get(product.id);
              const empty = count === 0;
              return (
                <li key={product.id}>
                  <label className={`${styles.option} ${empty ? styles.optionEmpty : ""}`}>
                    <input
                      type="checkbox"
                      className={styles.checkbox}
                      checked={selected.has(product.id)}
                      disabled={busy || empty}
                      onChange={() => toggle(product.id)}
                    />
                    <Thumb src={product.thumb} />
                    <span className={styles.text}>
                      <span className={styles.title}>{product.title}</span>
                      <span className={styles.meta}>{empty ? strings.no_files : format(strings.files, { count })}</span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      <footer className={styles.footer}>
        <div className={styles.status} role="status" aria-live="polite">
          {busy ? (
            <div className={styles.progress}>
              <span className={styles.progressText}>
                {format(strings.preparing, { done: progress.done, total: progress.total || "…" })}
              </span>
              <span className={styles.progressTrack} aria-hidden="true">
                <span className={styles.progressBar} style={{ width: `${percent}%` }} />
              </span>
            </div>
          ) : notice ? (
            <Notice tone={notice.tone} code={notice.code}>
              {notice.text}
            </Notice>
          ) : null}
        </div>

        <div className={styles.actions}>
          <span className={styles.summary}>
            {format(strings.summary, { products: selectedProducts.length, files: selectedFiles })}
          </span>
          <button
            type="button"
            className={styles.button}
            disabled={busy || selectedFiles === 0}
            onClick={() => download(selectedProducts)}
          >
            {busy ? <span className={styles.spinner} aria-hidden="true" /> : <DownloadIcon />}
            <span>{strings.download}</span>
          </button>
        </div>
      </footer>
    </>
  );
}

/** Product image with a placeholder when there is none or it fails to load. */
function Thumb({ src }) {
  const [broken, setBroken] = useState(false);
  const imageRef = useRef(null);

  // An image can fail before React hydrates and attaches onError.
  useEffect(() => {
    const image = imageRef.current;
    if (image && image.complete && image.naturalWidth === 0) setBroken(true);
  }, []);

  return (
    <span className={styles.thumb} aria-hidden="true">
      {src && !broken ? (
        <img
          ref={imageRef}
          src={src}
          alt=""
          width={48}
          height={48}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
        />
      ) : (
        <ImageIcon />
      )}
    </span>
  );
}

function Notice({ tone, code, detail, children }) {
  const Icon = tone === "success" ? CheckIcon : tone === "info" ? InfoIcon : AlertIcon;
  return (
    <p className={`${styles.notice} ${styles[`notice_${tone}`] || ""}`}>
      <Icon />
      <span>
        {children}
        {code ? <span className={styles.code}>Code: {code}</span> : null}
        {detail ? <span className={styles.code}>Details: {detail}</span> : null}
      </span>
    </p>
  );
}

const iconProps = {
  width: 20,
  height: 20,
  viewBox: "0 0 20 20",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
  focusable: "false",
};

function DownloadIcon() {
  return (
    <svg {...iconProps}>
      <path d="M10 3v9.5M6 9l4 4 4-4M4 15.5h12" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg {...iconProps}>
      <circle cx="10" cy="10" r="7.5" />
      <path d="M6.8 10.2l2.2 2.2 4.2-4.6" />
    </svg>
  );
}

function AlertIcon() {
  return (
    <svg {...iconProps}>
      <circle cx="10" cy="10" r="7.5" />
      <path d="M10 6.2v4.6M10 13.6v.1" />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg {...iconProps}>
      <circle cx="10" cy="10" r="7.5" />
      <path d="M10 9.2v4.6M10 6.4v.1" />
    </svg>
  );
}

function ImageIcon() {
  return (
    <svg {...iconProps}>
      <rect x="3" y="4" width="14" height="12" rx="2" />
      <circle cx="7.5" cy="8.3" r="1.3" />
      <path d="M3.5 14l4-4 3 3 2-2 4 3.5" />
    </svg>
  );
}
