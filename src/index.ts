import { CONFIG, HEADERS } from './config.ts';
import { fetchAllOrderSummaries, fetchOrderDetails, getAuthenticatedSession } from './gobilda.ts';
import {
  buildRowValues,
  ensureHeadersAndFormatting,
  getTargetSheet,
  readExistingRows,
} from './sheet.ts';
import { computeOrderStatus, resolveShippingStatus } from './tracking.ts';

/**
 * Main scheduled entry point.
 * Reads the spreadsheet first, skips orders already marked "Delivered",
 * and updates any new or in-progress orders.
 */
export function syncGoBildaOrders(): void {
  runSync(false);
}

/**
 * Forces a full re-fetch of every order's details and carrier tracking status,
 * including rows previously marked "Delivered".
 */
export function forceRefreshAllOrders(): void {
  runSync(true);
}

function runSync(forceRefresh: boolean): void {
  const sheet = getTargetSheet();
  ensureHeadersAndFormatting(sheet);

  const existingMap = readExistingRows(sheet);
  const jar = getAuthenticatedSession();
  const orders = fetchAllOrderSummaries(jar, existingMap, forceRefresh);
  Logger.log(`Fetched ${orders.length} order summaries from goBILDA.`);

  const nowStr = Utilities.formatDate(
    new Date(),
    Session.getScriptTimeZone() || 'America/Los_Angeles',
    'yyyy-MM-dd HH:mm'
  );

  let updatedCount = 0;
  let skippedCount = 0;

  for (const order of orders) {
    const prev = existingMap[order.orderId];
    const alreadyDelivered =
      !forceRefresh &&
      prev &&
      prev.status === CONFIG.STATUS_FULLY_COMPLETED &&
      prev.itemsText !== '';

    if (alreadyDelivered) {
      skippedCount++;
      continue;
    }

    const details = fetchOrderDetails(jar, order.orderId);
    const shipping = resolveShippingStatus(order.gobildaStatus, details.shipments);
    const status = computeOrderStatus(order.gobildaStatus, shipping);
    const rowValues = buildRowValues(order, details, shipping, status, nowStr);

    if (prev) {
      sheet.getRange(prev.rowIndex, 1, 1, HEADERS.length).setValues([rowValues]);
    } else {
      sheet.appendRow(rowValues);
    }
    updatedCount++;

    Utilities.sleep(300);
  }

  if (updatedCount > 0) {
    const lastRow = sheet.getLastRow();
    if (lastRow > 2) {
      sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).sort({ column: 1, ascending: false });
    }
  }

  Logger.log(
    `Sync complete. Updated/added: ${updatedCount}, skipped (already delivered): ${skippedCount}`
  );
}
