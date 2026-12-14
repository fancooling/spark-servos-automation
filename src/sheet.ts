import { CONFIG, HEADERS, getSpreadsheetConfig } from './config.ts';
import { escapeFormulaStr } from './html.ts';
import type { ExistingRowInfo, OrderDetails, OrderSummary, ShippingResolution } from './types.ts';

export function getTargetSheet(): GoogleAppsScript.Spreadsheet.Sheet {
  const { spreadsheetId, sheetGid } = getSpreadsheetConfig();
  const ss = SpreadsheetApp.openById(spreadsheetId);
  if (sheetGid === null) {
    const first = ss.getSheets()[0];
    if (!first) throw new Error('Target spreadsheet has no sheets.');
    return first;
  }
  const sheet = ss.getSheets().find((s) => s.getSheetId() === sheetGid);
  if (!sheet) {
    throw new Error(`Sheet tab with gid=${sheetGid} not found.`);
  }
  return sheet;
}

export function ensureHeadersAndFormatting(sheet: GoogleAppsScript.Spreadsheet.Sheet): void {
  if (sheet.getLastRow() > 0) {
    migrateLegacyStatusColumns(sheet);
    return;
  }

  sheet.getRange(1, 1, 1, HEADERS.length).setValues([[...HEADERS]]);
  sheet.setFrozenRows(1);

  const headerRange = sheet.getRange(1, 1, 1, HEADERS.length);
  headerRange.setFontWeight('bold');
  headerRange.setBackground('#e8f0fe');

  const widths = [115, 120, 155, 360, 75, 95, 85, 210, 155, 280, 130];
  widths.forEach((w, i) => sheet.setColumnWidth(i + 1, w));

  sheet.getRange('D:D').setWrap(true);
  sheet.getRange('H:H').setWrap(true);
  sheet.getRange('J:J').setWrap(true);

  const statusCol = sheet.getRange('C2:C1000');
  const rules = [
    SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo(CONFIG.STATUS_FULLY_COMPLETED)
      .setBackground('#d9ead3')
      .setFontColor('#274e13')
      .setRanges([statusCol])
      .build(),
    SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo('Shipped')
      .setBackground('#cfe2f3')
      .setFontColor('#073763')
      .setRanges([statusCol])
      .build(),
    SpreadsheetApp.newConditionalFormatRule()
      .whenTextContains('Awaiting')
      .setBackground('#fff2cc')
      .setFontColor('#7f6000')
      .setRanges([statusCol])
      .build(),
  ];
  sheet.setConditionalFormatRules(rules);
}

/**
 * One-time migration for existing sheets that still have separate
 * "Overall Status" (Col C) and "goBILDA Status" (Col D) columns.
 * Deletes Col D so existing rows (including skipped Delivered rows and
 * manual columns to the right) shift cleanly into the 11-column layout.
 */
function migrateLegacyStatusColumns(sheet: GoogleAppsScript.Spreadsheet.Sheet): void {
  const lastCol = sheet.getLastColumn();
  if (lastCol < 4) return;

  const headerRow = sheet
    .getRange(1, 1, 1, Math.min(lastCol, 12))
    .getDisplayValues()[0]
    .map((h) => String(h || '').trim());

  if (headerRow[2] === 'Overall Status' && headerRow[3] === 'goBILDA Status') {
    sheet.deleteColumn(4);
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([[...HEADERS]]);
    Logger.log('Migrated sheet: merged "Overall Status" and "goBILDA Status" into "Status".');
  } else if (headerRow[2] === 'Overall Status' && headerRow[3] === 'Items & Qty') {
    sheet.getRange(1, 3).setValue('Status');
  }
}

export function readExistingRows(
  sheet: GoogleAppsScript.Spreadsheet.Sheet
): Record<string, ExistingRowInfo> {
  const map: Record<string, ExistingRowInfo> = {};
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return map;

  const displayValues = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getDisplayValues();
  for (let i = 0; i < displayValues.length; i++) {
    const orderId = String(displayValues[i][0] || '').replace(/^#/, '').trim();
    if (!orderId) continue;
    map[orderId] = {
      rowIndex: i + 2,
      status: String(displayValues[i][2] || '').trim(),
      itemsText: String(displayValues[i][3] || '').trim(),
    };
  }
  return map;
}

export function buildRowValues(
  order: OrderSummary,
  details: OrderDetails,
  shipping: ShippingResolution,
  status: string,
  nowStr: string
): (string | number)[] {
  const itemsText = details.items
    .map((it) => `${it.qty} × ${it.name}${it.sku ? ` [${it.sku}]` : ''}`)
    .join('\n');

  const carriers = Array.from(new Set(shipping.shipments.map((s) => s.carrier).filter(Boolean))).join(
    ', '
  );

  let trackingCell = '';
  if (shipping.shipments.length === 1) {
    const s = shipping.shipments[0];
    trackingCell = s.trackingUrl
      ? `=HYPERLINK("${escapeFormulaStr(s.trackingUrl)}","${escapeFormulaStr(s.trackingNumber)}")`
      : `'${s.trackingNumber}`;
  } else if (shipping.shipments.length > 1) {
    trackingCell = shipping.shipments.map((s) => `${s.trackingNumber} (${s.carrier})`).join('\n');
  }

  const orderCell = `=HYPERLINK("${escapeFormulaStr(order.orderUrl)}","${escapeFormulaStr(order.orderId)}")`;

  return [
    orderCell,
    order.orderDate,
    status,
    itemsText,
    details.totalQty || '',
    details.grandTotal,
    carriers,
    trackingCell,
    shipping.status,
    shipping.details,
    nowStr,
  ];
}
