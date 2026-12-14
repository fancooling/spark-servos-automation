export const CONFIG = {
  BASE_URL: 'https://www.gobilda.com',
  MAX_PAGES: 20,
  STATUS_FULLY_COMPLETED: 'Delivered',
} as const;

export function getSpreadsheetConfig(): { spreadsheetId: string; sheetGid: number | null } {
  const props = PropertiesService.getScriptProperties();
  const spreadsheetId = (props.getProperty('SPREADSHEET_ID') || '').trim();
  if (!spreadsheetId) {
    throw new Error('Missing SPREADSHEET_ID in Script Properties.');
  }

  const rawGid = (props.getProperty('SHEET_GID') || '').trim();
  let sheetGid: number | null = null;
  if (rawGid !== '') {
    const parsed = Number(rawGid);
    if (!Number.isInteger(parsed)) {
      throw new Error(`Invalid SHEET_GID in Script Properties: "${rawGid}"`);
    }
    sheetGid = parsed;
  }

  return { spreadsheetId, sheetGid };
}

export const HEADERS: readonly string[] = [
  'Order #',
  'Order Date',
  'Overall Status',
  'goBILDA Status',
  'Items & Qty',
  'Total Qty',
  'Grand Total',
  'Carrier',
  'Tracking #',
  'Shipping Status',
  'Shipping Details',
  'Last Checked',
];
