# Data storage and privacy

## Where data lives

> v1.0 is local-only; the cloud column describes the deferred v2.0 design.

| Data | v1.0 (this device) | v2.0 (cloud, deferred) |
|---|---|---|
| Original statements (CSV; later XLSX/PDF/images) | Read in the browser, **never uploaded or stored** by MoneyBhai | Same |
| File fingerprint (SHA-256), file name, row references | Browser (IndexedDB) | Supabase (structured record) |
| Normalised transactions, decisions, shared expenses, approvals, audit | Browser (IndexedDB), synthetic data only | Supabase Postgres with RLS, synced across the user's devices |
| Generated Excel/PDF reports and backups | — (Phase 2) | Downloaded to the user's device; not kept in the cloud unless the user opts in |
| OAuth tokens | — | Server-side only, encrypted at rest |

Structured transactions are still **sensitive financial data** even though
original files stay on the device. They will be protected by authentication,
RLS and least-privilege server code.

## Demo mode

- Only synthetic data (`fixtures/synthetic`, also downloadable at `/samples/…`).
- A banner on every screen warns against importing real statements.
- State is stored in this browser's IndexedDB. The top bar shows "Saving…" or "Saved in this browser". If storage is unavailable (for example in some private windows), data is kept in memory and lost on reload, and the top bar shows "Not saved (storage unavailable)". Browser storage is **not guaranteed permanent**.
- **Reset demo** (Settings) deletes all demo state from this browser.
- Demo mode has no code that sends emails, creates calendar events or uploads files.

## Original documents

- They are parsed in memory and only structured rows are kept. Unrelated statement text, addresses and full account numbers are not retained; accounts store an alias and optional last four digits only.
- Files are treated as untrusted: text is parsed, never executed, and descriptions are displayed as plain text. Formula neutralisation (`sanitiseCellText`) is applied to spreadsheet exports in Phase 2.
- If a file is needed again on another device, the user reselects it; the fingerprint identifies it and dedup prevents double counting.
- Retention settings (Phase 3) will control only temporary app-managed copies, never the user's own files.

## Free-tier limitations (for later phases)

- Supabase Free projects pause after about a week of inactivity and must be resumed from the dashboard. Free tiers include no point-in-time backups, so downloadable backups are the user's safety net.
- Scheduled jobs on free infrastructure are best-effort, not exact to the minute.
- No end-to-end encryption is claimed.
