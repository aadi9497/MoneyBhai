# Build plan

Phase 1 record. Current scope: RELEASE_SCOPE.md. Status: ✅ done · 🟡 partial · ⬜ not started.

## MoneyBhai 2.0 milestones (mirrored in `src/lib/build-plan.ts`)

| Milestone | Status |
|---|---|
| 0 — Repository audit and plan | ✅ accepted |
| 1A — Verified runtime LLM connectivity | ✅ complete and approved; production verified (8/8, 1,115 ms, 461/325 tokens; merge `0440081`) |
| 1B.1 — Statement structure identification and normalisation | ✅ complete; production verified (`1ca7ba3`) |
| 1B.2 — Transaction classification and clarification | ✅ complete; PR #10 merged and production verified (owner, 2026-12-01) |
| 1C — Secure personal-profile intelligence (Package B: auth, privacy, consent, durable budget, encrypted sync) | 🟡 offline foundations built on `claude/package-b-secure-intelligence`; activation needs owner setup and approval |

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

## Phase 2 — Financial intelligence ✅

Dashboards (monthly, yearly, lifetime; draft vs approved), Master Data, XLSX
statement and historical workbook import, consolidated Excel export, PDF BI
report, synthetic Jan–Jul 2026 history. Engine: `analytics.ts`, `workbook.ts`;
reports: `src/lib/reports/`. Text-based PDF statement import was not built
(not straightforward without OCR-grade parsing).

## Phases 3–4 (revised v1.0 scope)

Defined in [RELEASE_SCOPE.md](RELEASE_SCOPE.md), which supersedes the
earlier roadmap. Progress is tracked in [PROJECT_STATUS.md](PROJECT_STATUS.md).

## Backend-first Phase 1 — Financial reconciliation skill ✅ (awaiting manual validation)

Owner-directed restructuring (2026-11-28). Details: [RECONCILIATION_SKILL.md](RECONCILIATION_SKILL.md).
`src/lib/build-plan.ts` (shown in the app) is intentionally unchanged: this phase does not modify the frontend.

| Item | Status | Notes |
|---|---|---|
| Project skill `moneybhai-financial-reconciliation` | ✅ | `.claude/skills/…/SKILL.md` + six reference files |
| Onboarding, categories (add/rename/redefine/merge/archive/subcategories), natural-language rulebook | ✅ | `src/lib/reconciliation/workspace.ts` |
| Source inventory and collection gate | ✅ | Coverage proven only by a verified printed period or the user's words |
| Extraction: CSV/XLSX (deterministic mapping), text PDF and text (LLM rows validated line by line), manual | ✅ | `extraction.ts`, `src/lib/files/pdf.ts` |
| Provisional LLM classification (precedence 6) with low-confidence and conflict questions | ✅ | `decisions.ts`, `review.ts` |
| Mandatory clarification gate (six questions + generated + interpreter questions) | ✅ | `review.ts` |
| Complete itemised preview with validation and hash | ✅ | `review.ts` |
| Explicit, hash-bound approval gate; reopen with versions | ✅ | `approval.ts` |
| Five JSON outputs and validated consolidated workbook | ✅ | `outputs.ts`, `workbook.ts` |
| Historical workbook import (generic) and exact restore (MoneyBhai format) | ✅ | `history.ts` |
| CLI runtime | ✅ | `scripts/moneybhai-skill.ts` |
| Synthetic test documents with hand-computed totals | ✅ | `fixtures/reconciliation-skill/` |
| Live session with real (private) documents | ⬜ | Manual validation by the owner — next step |

## Frontend integration — five-tab app ✅ (2026-11-29)

| Item | Status | Notes |
|---|---|---|
| Five tabs only; Money Owed, Bills, Review Centre, Import, Dashboards, Master Data, Reports and Ask screens removed | ✅ | `src/lib/navigation.ts`; removed routes return 404 |
| Start My Finances (empty profile, dynamic onboarding) and Explore Demo (isolated, resettable) | ✅ | `src/lib/app/state.ts`, `screens/onboarding.tsx`, `screens/welcome.tsx` |
| Eight-stage Monthly Reconciliation on the skill library | ✅ | `screens/reconcile.tsx`, `reconcile/documents.tsx`, `reconcile/stages.tsx` |
| Overview BI, Excel (consolidated workbook) and PDF from the approved ledger | ✅ | `src/lib/app/overview.ts`, `src/lib/reports/pdf.ts` |
| All Transactions, Rulebook, Settings | ✅ | `screens/` |
| Backup/restore, MoneyBhai workbook restore | ✅ | Settings |
| Optional AI wired with owner access code; local mode by default | ✅ | `/api/ai`, `RemoteAiRunner` |
| Generic historical workbook mapping in the app | ✅ | `/migrate` wizard — [HISTORICAL_MIGRATION.md](HISTORICAL_MIGRATION.md) |
| Vercel deployment | ⬜ | Awaits the owner ([DEPLOYMENT.md](DEPLOYMENT.md)) |
