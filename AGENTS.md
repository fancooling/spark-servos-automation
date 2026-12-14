# Project Context — `spark-servos-automation`

Public automation repository (`https://github.com/fancooling/spark-servos-automation`). Currently hosts the **goBILDA Order & Delivery Status Tracker** (Google Apps Script in TypeScript), with room to expand into multiple automations (organized into subfolders when additional automations are added).

## Security & Public-Repo Rules

- **This repository is PUBLIC.** Never commit credentials, API keys, Spreadsheet IDs, Apps Script IDs, real order IDs, tracking numbers, or street addresses anywhere in source files, comments, tests, or docs.
- Keep `.clasp.json`, `.clasprc.json`, `.env`, `dist/`, and `node_modules/` git-ignored.
- All user-specific IDs and secrets must be stored in Google Apps Script **Script Properties** (`PropertiesService.getScriptProperties()`).
- Always use synthetic dummy fixtures in `test/` (e.g., order `100000001`, tracking `9400100000000000000001`).

## Current Automation: goBILDA Order & Delivery Tracker

### Architecture
- **Runtime:** Standalone Google Apps Script (V8), owned by the user so spreadsheet editors cannot view or modify the script or its Script Properties.
- **Language & Build:** Modular TypeScript in `src/` bundled by `build.mjs` (`esbuild`, IIFE + top-level GAS entry point wrappers) into `dist/gobilda_order_tracker.js` + `dist/appsscript.json`.
- **Deployment:** Pushed directly from this host via `@google/clasp` (`npm run push`). No Web App deployment is used; runs on manual execution and a time-driven trigger configured in the Apps Script UI.
- **Minimal OAuth Scopes (`appsscript.json`):** `spreadsheets` and `script.external_request` only. Do **not** add `ScriptApp` trigger-management helpers that require `script.scriptapp`.

### Key Modules
- `src/index.ts` — Top-level entry points (`syncGoBildaOrders`, `forceRefreshAllOrders`) and main sync orchestration.
- `src/gobilda.ts` — BigCommerce auth (`login.php?action=check_login` with `authenticity_token` from `XSRF-TOKEN` and `sf_authenticity_token` from `SF-CSRF-TOKEN`), cookie caching (`GOBILDA_COOKIES_JSON`), early-stop pagination, and HTML parsers for order list & order detail pages.
- `src/tracking.ts` — Carrier tracking resolution (Shippo, Ship24, USPS Tracking API v3, UPS Track API v1) and status aggregation.
- `src/sheet.ts` — Target tab resolution (`SPREADSHEET_ID` / `SHEET_GID`), header/conditional formatting setup, existing-row lookup, and row builder.
- `src/config.ts`, `src/html.ts`, `src/types.ts` — Configuration, HTML/carrier utilities, and shared types.
- `test/tracker.test.ts` — Unit tests for HTML parsing, status progression, and early-stop pagination.

### Domain Behavior
- **Status progression (`Status`, Column C):** Single merged status column combining goBILDA status and carrier delivery state: pre-shipment goBILDA status (e.g., `Awaiting fulfillment`, `Partially Shipped`) → **`Shipped`** (when goBILDA marks `Completed`/shipped while still in transit or unverified) → **`Delivered`** (only when goBILDA completed/shipped the full order and every shipment is confirmed delivered by the carrier). Do not add granular `Shipped (...)` sub-states to Column C; detailed carrier scan info belongs in Columns I–J (`Shipping Status`, `Shipping Details`).
- **Spreadsheet-first / incremental syncing:** Read existing rows first. Skip `view_order` and carrier lookups for orders already marked `Delivered` (with items populated), and stop paginating older `order_status` pages once an already-delivered order is reached and no older open orders remain.
- **Preserve manual columns:** Only write Columns A–K; never overwrite columns added to the right of Column K.

### Script Properties (configured on `script.google.com`)
- **Required:** `GOBILDA_EMAIL`, `GOBILDA_PASSWORD`, `SPREADSHEET_ID`
- **Optional:** `SHEET_GID` (defaults to first tab if omitted)
- **Optional carrier tracking keys:** `SHIPPO_API_TOKEN`, `SHIP24_API_KEY`, `USPS_CLIENT_ID` + `USPS_CLIENT_SECRET`, `UPS_CLIENT_ID` + `UPS_CLIENT_SECRET`
- **Script-managed:** `GOBILDA_COOKIES_JSON` (cached session cookies)

## Standard Commands

Always run `npm test` and `npm run build` before committing or pushing:
- `npm run typecheck` — TypeScript check (`tsc --noEmit`)
- `npm test` — Run unit tests (`node --experimental-strip-types --test test/*.test.ts`)
- `npm run build` — Typecheck + bundle `dist/`
- `npm run push` — Build + `clasp push --force` to Google Apps Script
