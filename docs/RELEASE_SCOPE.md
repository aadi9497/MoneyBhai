# Release scope — MoneyBhai v1.0 (hackathon)

**Authoritative for implementation priorities.** Supersedes earlier plans and
roadmaps. [PRODUCT_SPEC.md](PRODUCT_SPEC.md) (Master Prompt v4.0) remains
authoritative for financial business rules. All existing accounting rules and
acceptance tests must be preserved.

## v1.0 — build

- Responsive web app (desktop and mobile browsers)
- Financial onboarding; multiple independent local profiles
- CSV and Excel statement import; basic text-based PDF only if straightforward
- Historical Excel workbook import; manual transaction entry
- Personalised categories and rules; deterministic classification
- Deduplication and financial validation; structured Review Centre
- Shared expenses; receivables, payables and settlements
- Monthly approval
- Monthly, yearly and lifetime dashboards; month-by-category matrix; consolidated Master Data
- Excel report generation; downloadable PDF BI report
- Recurring bill checklist with manual payment confirmation
- In-app outstanding-payment indicators
- Local browser persistence (IndexedDB); basic backup and restore
- Synthetic demo data; Vercel deployment

## Deferred to v2.0 (after the hackathon) — do not build, configure or install

Supabase and cloud database · authentication · cloud storage and cross-device
sync · Gmail · Google Calendar · background reminder automation · automated
report delivery · advanced OCR and scanned documents · screenshot extraction ·
Ask Bhai assistant · external AI APIs · PWA and push notifications.

## Architecture

- No backend and no external APIs. All records live in IndexedDB on the device.
- Keep persistence behind `src/lib/store/`, and keep the engine (`src/lib/finance/`) storage-agnostic, so Supabase can be added in v2.0 without rewriting it.
- The UI must state that records are device-specific and do not sync.

## Phases

| Phase | Content | Status |
|---|---|---|
| 1 | Reconciliation, CSV import, classification, shared expenses, review, monthly approval | ✅ Done |
| 2 | Dashboards, historical analysis, master ledger, Excel import/export, PDF reports | ✅ Done |
| 3 | Onboarding, local profiles, bill checklist, backup and restore, Money Owed improvements | ⬜ |
| 4 | UI refinement, regression tests, desktop and mobile verification, Vercel deployment, demo preparation | ⬜ |

**Backend-first restructuring (owner instruction, 2026-11-28).** Before Phases 3–4, the
reconciliation workflow is built backend-first as a Claude Code skill
(`moneybhai-financial-reconciliation`, see [RECONCILIATION_SKILL.md](RECONCILIATION_SKILL.md)).
Backend-first Phase 1 (the skill) is done and awaits the owner's manual validation; later
backend-first phases will be agreed with the owner. It uses no external API: Claude Code's
own reasoning interprets documents during testing, and every figure is computed by the engine.
