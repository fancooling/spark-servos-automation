# goBILDA Order & Delivery Tracker

TypeScript Google Apps Script project that periodically checks your goBILDA orders (`account.php?action=order_status`), extracts items/quantities and tracking numbers from each order detail page, verifies real carrier delivery status, and updates your Google Sheet.

Because goBILDA marks an order `Completed` as soon as it ships, **Status** stays **`Shipped`** while in transit and only changes to **`Delivered`** once the order is fully shipped and every package is confirmed delivered by the carrier (and is skipped on all future runs).

## Project Structure

- `src/index.ts` — Apps Script entry points (`syncGoBildaOrders`, `forceRefreshAllOrders`)
- `src/gobilda.ts` — goBILDA login, cookie caching, early-stop pagination, and HTML parsers
- `src/tracking.ts` — Carrier tracking adapters (Shippo, Ship24, USPS v3, UPS v1)
- `src/sheet.ts` — Google Sheets formatting, row upserting, and sorting
- `src/config.ts` / `src/html.ts` / `src/types.ts` — Configuration, HTML helpers, and types
- `build.mjs` — Bundles `src/index.ts` → `dist/gobilda_order_tracker.js` via `esbuild`
- `appsscript.json` — Apps Script V8 manifest & OAuth scopes

## Publishing directly to script.google.com (`clasp`)

1. Enable the Apps Script API once at https://script.google.com/home/usersettings (**Google Apps Script API → On**).
2. Install dependencies:
   ```bash
   npm install
   ```
3. Log in with `clasp` (on a headless Linux host, use `--no-localhost`):
   ```bash
   npx clasp login --no-localhost
   ```
4. Copy `.clasp.json.example` to `.clasp.json` and paste your project's **Script ID** (from **Project Settings → Script ID** on script.google.com):
   ```bash
   cp .clasp.json.example .clasp.json
   ```
5. Build and push straight to Google Apps Script:
   ```bash
   npm run push
   ```
   *(Only uploads `dist/` code + `appsscript.json`; never modifies Script Properties or Triggers.)*

## Script Properties (set once on script.google.com)

Open **Project Settings → Script Properties**:
- **Required:**
  - `GOBILDA_EMAIL` — your goBILDA account email
  - `GOBILDA_PASSWORD` — your goBILDA account password
  - `SPREADSHEET_ID` — target Google Spreadsheet ID (from `/d/<SPREADSHEET_ID>/edit`)
  - `SHEET_GID` — *(optional)* numeric tab `gid` (defaults to the first tab if omitted)
- **Optional (for automatic carrier delivery verification):**
  - Multi-carrier (USPS + UPS + FedEx): `SHIPPO_API_TOKEN` or `SHIP24_API_KEY`
  - Direct official APIs: `USPS_CLIENT_ID` + `USPS_CLIENT_SECRET`, and/or `UPS_CLIENT_ID` + `UPS_CLIENT_SECRET`

## Development Commands

- `npm run typecheck` — Run `tsc --noEmit`
- `npm test` — Run local unit tests against HTML & status logic
- `npm run build` — Type-check and build `dist/`
- `npm run push` — Build and push to Google Apps Script via `clasp`
