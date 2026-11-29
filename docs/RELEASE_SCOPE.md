# Release scope — MoneyBhai v1.0 (hackathon)

**Authoritative for implementation priorities.** Supersedes earlier plans and
roadmaps. [PRODUCT_SPEC.md](PRODUCT_SPEC.md) (Master Prompt v4.0) remains
authoritative for financial business rules. All existing accounting rules and
acceptance tests must be preserved.

## v1.0 — build

- Responsive web app (desktop and mobile browsers)
- Financial onboarding; multiple independent local profiles
- CSV and Excel statement import; basic text-based PDF only if straightforward
- Historical Excel workbook import (in-app migration wizard, [HISTORICAL_MIGRATION.md](HISTORICAL_MIGRATION.md)); manual transaction entry
- Personalised categories and rules; deterministic classification
- Deduplication and financial validation; structured Review Centre
- Shared expenses recorded as the user's exact personal amount (no money-owed tracking)
- Monthly approval
- Monthly, yearly and lifetime dashboards; month-by-category matrix; consolidated Master Data
- Excel report generation; downloadable PDF BI report
- Local browser persistence (IndexedDB); basic backup and restore
- Synthetic demo data; Vercel deployment
- Optional runtime AI (owner instruction, 2026-11-29): server-side, provider-independent, Gemini first; off by default; synthetic data only until the provider's data-handling terms are verified — see [RUNTIME_AI.md](RUNTIME_AI.md)

## Permanently removed from scope (owner decision)

Money Owed (receivables, payables, settlements, outstanding-payment indicators) and a standalone Bills & Obligations feature. Earlier mentions in [PRODUCT_SPEC.md](PRODUCT_SPEC.md) are superseded. Frontend integration (2026-11-29) removed them from the app, the Excel workbook and the PDF report.

## Deferred to v2.0 (after the hackathon) — do not build, configure or install

Supabase and cloud database · authentication · cloud storage and cross-device
sync · Gmail · Google Calendar · background reminder automation · automated
report delivery · advanced OCR and scanned documents · screenshot extraction ·
Ask Bhai assistant · PWA and push notifications. (External AI is no longer deferred: see the optional runtime AI above.)

## Architecture

- Financial records and original statements stay on the device (IndexedDB). The only server component is the optional runtime AI endpoint (`/api/ai`), which receives minimal, redacted operation inputs — never statement files — and stores nothing.
- Keep persistence behind `src/lib/store/`, and keep the engine (`src/lib/finance/`) storage-agnostic, so Supabase can be added in v2.0 without rewriting it.
- The UI must state that records are device-specific and do not sync.

## Phases

| Phase | Content | Status |
|---|---|---|
| 1 | Reconciliation, CSV import, classification, shared expenses, review, monthly approval | ✅ Done |
| 2 | Dashboards, historical analysis, master ledger, Excel import/export, PDF reports | ✅ Done |
| 3 | Onboarding, local profiles, backup and restore — delivered by frontend integration (five tabs on the skill library) | ✅ Done |
| 4 | UI refinement, regression tests, desktop and mobile verification, Vercel deployment, demo preparation | 🟡 Verified locally; deployment awaits the owner |

**Backend-first restructuring (owner instruction, 2026-11-28).** Before Phases 3–4, the
reconciliation workflow is built backend-first as a Claude Code skill
(`moneybhai-financial-reconciliation`, see [RECONCILIATION_SKILL.md](RECONCILIATION_SKILL.md)).
Backend-first Phase 1 (the skill) is done and awaits the owner's manual validation; later
backend-first phases will be agreed with the owner. It uses no external API: Claude Code's
own reasoning interprets documents during testing, and every figure is computed by the engine.
Backend-first Phase 2 (runtime AI, 2026-11-29) makes that interpretation available to the deployed
app through `src/lib/ai/` without Claude Code — see [RUNTIME_AI.md](RUNTIME_AI.md).
