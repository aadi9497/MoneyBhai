# Build plan

Tracks spec §28. Status: ✅ done · 🟡 partial · ⬜ not started.

## Phase 1 — Web application and financial reconciliation ✅ (this PR)

| Item | Status | Notes |
|---|---|---|
| Responsive application shell | ✅ | Desktop sidebar (spec §23 menu), mobile tab bar plus More |
| Synthetic demonstration mode | ✅ | Two demo profiles; IndexedDB persistence; Reset Demo; persistent warning banner |
| Local CSV import | ✅ | Papa Parse in the browser, 5 MB / 20k-row limits |
| Column mapping | ✅ | Header detection, debit/credit or signed amounts, sign convention, date-format selection with ambiguity detection, decimal comma, currency column, saved per-account mappings, preview with row errors, balance check |
| Manual transaction entry | ✅ | Add or delete manual entries |
| Account and category configuration | ✅ | Accounts (alias plus last 4), categories (rename, add, archive), income sources, policies |
| Normalisation | ✅ | Merchant normalisation |
| Financial accounting rules | ✅ | See FINANCIAL_RULES.md |
| Duplicate detection | ✅ | File fingerprint, content IDs, possible-duplicate review |
| Income/expense classification, refunds, transfers | ✅ | Precedence engine with reasons |
| Shared-expense calculation | ✅ | Equal, exact, percentage; someone-else-paid; settlements; waivers |
| Structured review queue | ✅ | 10 issue kinds, each with a reason and inline resolution |
| Monthly approval | ✅ | Checklist, itemised preview, approve, lock, reopen, versions |
| Approved financial ledger | ✅ | Snapshot-based master ledger view |
| Financial acceptance tests | ✅ | Engine (`tests/acceptance.test.ts`) and UI (`e2e/acceptance-workflow.spec.ts`) |

Phase 1 limitations, carried forward:

- Reimbursement matching is manual: the user picks the receivable. Automatic match suggestions come in Phase 2.
- Coverage is "any transaction in the month, or confirmed no activity"; there is no statement-period overlap analysis yet.
- Learned classification is a merchant → category memory from approved months, not a statistical model.
- There is no conversational review yet. The engine actions are designed to be shared with Ask Bhai.
- Demo state lives in browser storage, which is not guaranteed permanent.

## Phase 2 — Financial intelligence and reporting ⬜

Dashboards (monthly, yearly, lifetime; Recharts), historical category matrix,
drill-through, consolidated Excel workbook (ExcelJS, with formula-injection
protection and reopen validation), PDF BI report, historical workbook import,
local PDF/OCR (PDF.js, Tesseract.js, Web Workers), structured Ask Bhai,
reimbursement match suggestions, then an early synthetic-data deployment.

## Phase 3 — Private database and automation ⬜

Supabase Free (Auth, Postgres, RLS, Cron), multiple private profiles,
onboarding interview, sync with idempotent IDs, isolation tests, bills and
checklists, the reminder scheduler, Gmail (send-only), Google Calendar,
scheduled reports, data export and deletion.

## Phase 4 — Redesign, test and publish ⬜

Design pass, accessibility, security tests, Vercel Hobby deployment, public
demo verification, and a demo script of five minutes or less.

## Subsequent enhancements (kept on the roadmap)

Installable PWA, Web Push, offline sync, local folder integration,
password-encrypted backup and restore, budgets and goals, anomaly detection,
and optional safe generative AI.
