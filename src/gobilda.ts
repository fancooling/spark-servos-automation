import { CONFIG } from './config.ts';
import {
  buildCarrierTrackingUrl,
  cleanText,
  decodeHtml,
  detectCarrierFromUrl,
  normalizeCarrier,
} from './html.ts';
import type { CookieJar, ExistingRowInfo, OrderDetails, OrderItem, OrderSummary, Shipment } from './types.ts';

// ---------------------------------------------------------------------------
// Authenticated session & HTTP helpers
// ---------------------------------------------------------------------------

export function getAuthenticatedSession(): CookieJar {
  const props = PropertiesService.getScriptProperties();
  const cachedRaw = props.getProperty('GOBILDA_COOKIES_JSON');

  if (cachedRaw) {
    try {
      const cachedJar = JSON.parse(cachedRaw) as CookieJar;
      const probe = fetchAuthRaw(cachedJar, `${CONFIG.BASE_URL}/account.php?action=order_status`);
      if (probe.getResponseCode() === 200) {
        props.setProperty('GOBILDA_COOKIES_JSON', JSON.stringify(cachedJar));
        return cachedJar;
      }
    } catch {
      // Fall through to fresh login
    }
  }

  const freshJar = loginGoBilda();
  props.setProperty('GOBILDA_COOKIES_JSON', JSON.stringify(freshJar));
  return freshJar;
}

export function loginGoBilda(): CookieJar {
  const props = PropertiesService.getScriptProperties();
  const email = props.getProperty('GOBILDA_EMAIL');
  const password = props.getProperty('GOBILDA_PASSWORD');

  if (!email || !password) {
    throw new Error('Missing GOBILDA_EMAIL or GOBILDA_PASSWORD in Script Properties.');
  }

  const jar: CookieJar = {};

  const initResp = UrlFetchApp.fetch(`${CONFIG.BASE_URL}/login.php`, {
    method: 'get',
    followRedirects: false,
    muteHttpExceptions: true,
    headers: {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  mergeCookies(jar, initResp);

  if (initResp.getResponseCode() !== 200) {
    throw new Error(`GET /login.php failed with HTTP ${initResp.getResponseCode()}`);
  }

  const payload: Record<string, string> = {
    login_email: email,
    login_pass: password,
  };
  if (jar['XSRF-TOKEN']) payload.authenticity_token = jar['XSRF-TOKEN'];
  if (jar['SF-CSRF-TOKEN']) payload.sf_authenticity_token = jar['SF-CSRF-TOKEN'];

  const loginResp = UrlFetchApp.fetch(`${CONFIG.BASE_URL}/login.php?action=check_login`, {
    method: 'post',
    payload,
    followRedirects: false,
    muteHttpExceptions: true,
    headers: {
      Cookie: formatCookies(jar),
      Origin: CONFIG.BASE_URL,
      Referer: `${CONFIG.BASE_URL}/login.php`,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
  });
  mergeCookies(jar, loginResp);

  const loc = getHeader(loginResp, 'location');
  if (loginResp.getResponseCode() >= 400 || (loc && /login\.php/i.test(loc))) {
    throw new Error(
      `goBILDA login failed (HTTP ${loginResp.getResponseCode()}${loc ? ` -> ${loc}` : ''}). ` +
        'Verify GOBILDA_EMAIL/GOBILDA_PASSWORD.'
    );
  }

  return jar;
}

export function fetchAuthHtml(jar: CookieJar, url: string): string {
  let resp = fetchAuthRaw(jar, url);
  if (resp.getResponseCode() === 302 && /login\.php/i.test(getHeader(resp, 'location'))) {
    const freshJar = loginGoBilda();
    for (const k of Object.keys(jar)) delete jar[k];
    Object.assign(jar, freshJar);
    PropertiesService.getScriptProperties().setProperty('GOBILDA_COOKIES_JSON', JSON.stringify(jar));
    resp = fetchAuthRaw(jar, url);
  }

  const code = resp.getResponseCode();
  if (code !== 200) {
    const loc = getHeader(resp, 'location');
    throw new Error(`GET ${url} returned HTTP ${code}${loc ? ` -> ${loc}` : ''}`);
  }
  return resp.getContentText();
}

function fetchAuthRaw(jar: CookieJar, url: string): GoogleAppsScript.URL_Fetch.HTTPResponse {
  const resp = UrlFetchApp.fetch(url, {
    method: 'get',
    followRedirects: false,
    muteHttpExceptions: true,
    headers: {
      Cookie: formatCookies(jar),
      Referer: `${CONFIG.BASE_URL}/account.php`,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
  });
  mergeCookies(jar, resp);
  return resp;
}

function mergeCookies(jar: CookieJar, resp: GoogleAppsScript.URL_Fetch.HTTPResponse): void {
  const headers = resp.getAllHeaders() as Record<string, string | string[]>;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== 'set-cookie') continue;
    const raw = headers[key];
    const list = Array.isArray(raw) ? raw : [raw];
    for (const cookieStr of list) {
      const firstPart = String(cookieStr).split(';')[0];
      const eq = firstPart.indexOf('=');
      if (eq <= 0) continue;
      const name = firstPart.slice(0, eq).trim();
      const val = firstPart.slice(eq + 1).trim();
      if (val === 'deleted' || val === '') {
        delete jar[name];
      } else {
        jar[name] = val;
      }
    }
  }
}

function formatCookies(jar: CookieJar): string {
  return Object.keys(jar)
    .map((k) => `${k}=${jar[k]}`)
    .join('; ');
}

function getHeader(resp: GoogleAppsScript.URL_Fetch.HTTPResponse, targetName: string): string {
  const headers = resp.getAllHeaders() as Record<string, string | string[]>;
  const lower = targetName.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      const v = headers[key];
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return '';
}

// ---------------------------------------------------------------------------
// Order list & detail fetching + HTML parsers
// ---------------------------------------------------------------------------

export function fetchAllOrderSummaries(
  jar: CookieJar,
  existingMap: Record<string, ExistingRowInfo>,
  forceRefresh: boolean,
  fetcher: (j: CookieJar, url: string) => string = fetchAuthHtml
): OrderSummary[] {
  const all: OrderSummary[] = [];
  const seenIds = new Set<string>();
  let nextUrl: string | null = `${CONFIG.BASE_URL}/account.php?action=order_status`;

  // Track which existing sheet rows are still not fully delivered
  const remainingOpenIds = new Set<string>();
  if (!forceRefresh) {
    for (const [id, row] of Object.entries(existingMap)) {
      if (row.status !== CONFIG.STATUS_FULLY_COMPLETED || row.itemsText === '') {
        remainingOpenIds.add(id);
      }
    }
  }

  for (let page = 1; page <= CONFIG.MAX_PAGES && nextUrl; page++) {
    const html = fetcher(jar, nextUrl);
    const pageOrders = parseOrderListHtml(html);

    let oldestAlreadySynced = false;
    pageOrders.forEach((order, idx) => {
      if (!seenIds.has(order.orderId)) {
        seenIds.add(order.orderId);
        all.push(order);
      }
      remainingOpenIds.delete(order.orderId);

      if (idx === pageOrders.length - 1) {
        const prev = existingMap[order.orderId];
        if (prev && prev.status === CONFIG.STATUS_FULLY_COMPLETED && prev.itemsText !== '') {
          oldestAlreadySynced = true;
        }
      }
    });

    // Orders are listed newest-first; once we hit an already-delivered order from
    // the sheet and no older open orders remain, stop paginating older pages.
    if (!forceRefresh && oldestAlreadySynced && remainingOpenIds.size === 0) {
      break;
    }

    const nextMatch = html.match(
      /<li[^>]*class="[^"]*pagination-item--next[^"]*"[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"/i
    );
    if (nextMatch) {
      const href = decodeHtml(nextMatch[1]);
      nextUrl = href.startsWith('http') ? href : `${CONFIG.BASE_URL}${href}`;
    } else {
      nextUrl = null;
    }
  }

  return all;
}

export function fetchOrderDetails(jar: CookieJar, orderId: string): OrderDetails {
  const html = fetchAuthHtml(jar, `${CONFIG.BASE_URL}/account.php?action=view_order&order_id=${orderId}`);
  return parseOrderDetailHtml(html);
}

export function parseOrderListHtml(html: string): OrderSummary[] {
  const results: OrderSummary[] = [];
  const ulMatch = html.match(/<ul[^>]*class="[^"]*account-list[^"]*"[^>]*>([\s\S]*?)<\/ul>/i);
  const scope = ulMatch ? ulMatch[1] : html;
  const itemMatches = scope.match(/<li[^>]*class="[^"]*account-listItem[^"]*"[^>]*>[\s\S]*?<\/li>/gi) || [];

  for (const li of itemMatches) {
    const idMatch = li.match(/order_id(?:=|&#x3D;)(\d+)/i);
    if (!idMatch) continue;

    const statusMatch = li.match(
      /<h6[^>]*class="[^"]*account-orderStatus-label[^"]*"[^>]*>([\s\S]*?)<\/h6>/i
    );
    const placedMatch = li.match(/Order Placed<\/h6>\s*<span[^>]*>([\s\S]*?)<\/span>/i);
    const descMatch = li.match(
      /<p[^>]*class="[^"]*account-product-description[^"]*"[^>]*>([\s\S]*?)<\/p>/i
    );

    results.push({
      orderId: idMatch[1],
      orderUrl: `${CONFIG.BASE_URL}/account.php?action=view_order&order_id=${idMatch[1]}`,
      gobildaStatus: statusMatch ? cleanText(statusMatch[1]) : 'Unknown',
      orderDate: placedMatch ? cleanText(placedMatch[1]) : '',
      summaryHint: descMatch ? cleanText(descMatch[1]) : '',
    });
  }

  return results;
}

export function parseOrderDetailHtml(html: string): OrderDetails {
  const items: OrderItem[] = [];
  let totalQty = 0;

  const contentsStart = html.indexOf('Order Contents');
  const contentsEnd = html.indexOf('account-orderTotal', contentsStart !== -1 ? contentsStart : 0);
  const itemsScope =
    contentsStart !== -1
      ? html.slice(contentsStart, contentsEnd !== -1 ? contentsEnd : contentsStart + 30000)
      : html;

  const productBlocks =
    itemsScope.match(/<div[^>]*class="[^"]*account-product-body[^"]*"[^>]*>[\s\S]*?<\/div>/gi) || [];

  for (const block of productBlocks) {
    const titleMatch = block.match(
      /<h5[^>]*class="[^"]*account-product-title[^"]*"[^>]*>([\s\S]*?)<\/h5>/i
    );
    if (!titleMatch) continue;

    const rawTitle = cleanText(titleMatch[1]);
    const qtyMatch = rawTitle.match(/^(\d+)\s*[×x]\s*(.+)$/i);
    const qty = qtyMatch ? parseInt(qtyMatch[1], 10) : 1;
    const name = qtyMatch ? qtyMatch[2].trim() : rawTitle;

    const skuMatch = block.match(/<pre[^>]*>\s*SKU:\s*([\s\S]*?)<\/pre>/i);
    const sku = skuMatch ? cleanText(skuMatch[1]) : '';

    const priceMatch = block.match(
      /<span[^>]*class="[^"]*account-product-price[^"]*"[^>]*>([\s\S]*?)<\/span>/i
    );
    const price = priceMatch ? cleanText(priceMatch[1]) : '';

    totalQty += qty;
    items.push({ qty, name, sku, price });
  }

  const grandTotalMatch = html.match(/Grand total:<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i);
  const grandTotal = grandTotalMatch ? cleanText(grandTotalMatch[1]) : '';

  const shipments: Shipment[] = [];
  const seenTrack = new Set<string>();
  const trackRegex =
    /<dt[^>]*class="[^"]*definitionList-key[^"]*"[^>]*>\s*Tracking Link:\s*<\/dt>\s*<dd[^>]*class="[^"]*definitionList-value[^"]*"[^>]*>([\s\S]*?)<\/dd>/gi;

  let m: RegExpExecArray | null;
  while ((m = trackRegex.exec(html)) !== null) {
    const rawDd = m[1];
    const hrefMatch = rawDd.match(/href="([^"]+)"/i);
    const rawHref = hrefMatch ? decodeHtml(hrefMatch[1]) : '';
    const text = cleanText(rawDd);
    if (!text) continue;

    // Typical format: "9400100000000000000001 — USPS"
    const parts = text.split(/\s*(?:—|–|-)\s*/);
    const trackingNumber = parts[0].trim();
    const carrierRaw = parts.length > 1 ? parts.slice(1).join(' ').trim() : '';
    const carrier = normalizeCarrier(carrierRaw || detectCarrierFromUrl(rawHref), trackingNumber);

    if (!trackingNumber || seenTrack.has(trackingNumber)) continue;
    seenTrack.add(trackingNumber);

    shipments.push({
      trackingNumber,
      carrier,
      trackingUrl: buildCarrierTrackingUrl(carrier, trackingNumber) || rawHref,
    });
  }

  return { items, totalQty, grandTotal, shipments };
}
