# Project status

_Last updated: Backend-first Phase 1 (reconciliation skill) · branch `claude/backend-first-reconciliation-skill`_

## Backend-first Phase 1 — reconciliation skill ✅ (awaiting the owner's manual validation)

The owner restructured the sequence to build the backend first. The
`moneybhai-financial-reconciliation` Claude Code skill is implemented: onboarding,
source inventory and collection gate, CSV/XLSX/text-PDF/manual extraction with
evidence validation, provisional LLM classification, the mandatory clarification
gate, a complete itemised preview, a hash-bound explicit approval gate, five JSON
outputs and a validated consolidated workbook, historical workbook import and
exact restore. The frontend is unchanged. Details, invocation and actual test
results: [RECONCILIATION_SKILL.md](RECONCILIATION_SKILL.md).

**Checkpoint (before live acceptance):** reopening is now a draft revision; the approved version stays official in the ledger, dashboards, analytics and reports until the revision is approved, and a cancelled revision restores the month exactly. Financial rule parity covers housing every month, question ordering, credit-balance refunds, rewards, cash policy, transfers, returned investments, fees, consolidation, rule scopes and a complete preview. Historical workbook months are drafts needing explicit approval. Tests: lint ✅ · typecheck ✅ · unit 184/184 ✅ · build ✅ · Playwright 18/18 ✅. Generalisation audit: [GENERALISATION_AUDIT.md](GENERALISATION_AUDIT.md). Pending: original workbook format preservation, Excel charts. Ready for the live reconciliation interview.

**Backend-first Phase 2 — runtime AI (2026-11-29):** `src/lib/ai/` makes the skill's interpretation layer executable by the deployed app: provider interface, Gemini adapter, six operations (document mapping/reading, account identification, rule interpretation, classification, dynamic questions, insights), server-enforced demo mode on approved synthetic datasets, private mode only with the owner's opt-in and user consent, `POST/GET /api/ai`, browser `RemoteAiRunner`, and the skill's gates as `workflowState()`. Investment interpretation now uses account type, direction and matching records. Both live acceptance tests (two independent users) were approved and their ledgers verified unchanged. Tests: lint ✅ · typecheck ✅ · unit 211/211 ✅ · build ✅ · Playwright 18/18 ✅. Live model verification: pending credentials (`npm run ai:live-check`). Details: [RUNTIME_AI.md](RUNTIME_AI.md).

**Live acceptance test (completed):** the owner's first live October 2026 reconciliation is under way. It found that user-layout history workbooks with formula rows could not be imported (fixed in `e0e0349`). The owner chose to **defer the historical workbook import** until the October reconciliation is validated; the owner's workbook stays untouched and no historical value is changed or rounded without the owner's approval.

**Pending — historical import phase** (owner-requested, deferred):
- Handling formula-generated transaction values (amounts computed by formulas in transaction rows).
- User-approved rounding of historical half-cent amounts (results of split formulas that are not whole cents) — only with the owner's stated amount per row (`confirmedAmounts`).
- Normalising insignificant Excel floating-point artefacts — only with the owner's confirmation per row; never automatic.
- Historical account mapping (workbook account labels → profile accounts, including a generic "credit card" label and a travel card whose currency is unconfirmed).
- Refund classifications for negative historical rows.
- Potential duplicate income entries (same date and amount labelled in different months).
- Consolidated historical review and approval (one review of all imported draft months, with an explicit approval naming every month).


## Done

**Phase 1** — CSV import, deterministic classification, deduplication, shared expenses and settlements, Review Centre, monthly approval with immutable versions, manual entries, settings, two synthetic demo profiles in IndexedDB.

**Phase 2**
- **Dashboards** (`/insights`): monthly, yearly and lifetime views. Shows income, expenses, savings, savings rate, investments, receivables and payables, a category breakdown, income vs expenses, monthly and cumulative savings, month-on-month comparison and a month × category matrix. Filters: period, account and include drafts. Every figure and chart drills through to its transactions. Approved months use their snapshot; draft months are shown only when you include them, and are badged and drawn hatched.
- **Master Data** (`/master-data`): every approved transaction, searchable, filterable by month range, account, type and category, with live totals.
- **Excel import**: `.xlsx` statements use the existing mapping, preview and duplicate flow, with a sheet picker. Historical workbooks have sheet selection, column mapping, type, category and account label mapping, and a personal-share column. Totals rows (aggregating formulas such as SUM/SUMIF, ranges or links to other sheets, or `Total`/balance labels) and summary sheets are never imported; a formula that only computes its own row (a serial number like `=A14+1`, a running balance, `=400.5+25`) keeps the row as a transaction with the formula in its provenance, and an amount that is not a whole number of cents is refused with its Excel row until the user confirms the exact amount (`confirmedAmounts`, never rounded); stated totals are checked against the rows. Duplicates are prevented by per-sheet fingerprints, content IDs and closed-month locks. Workbook classifications sit at precedence 2b. After import you explicitly confirm coverage and the month-end checks, then approve.
- **Excel export**: Summary, Category Matrix, Master Data, Income, Other Entries, Outstanding Money, Bills & Obligations (a note until Phase 3), Assumptions & Rules with validation, and one expense sheet per approved month. Totals rows are formulas.
- **PDF BI report**: KPIs, charts, category breakdown and matrix, trends, savings, investments, outstanding money and validation.
- Reports use approved months only and are refused unless all validation checks pass (ledger = snapshot per month, Summary = Master Data, matrix = expenses, sheet totals = lifetime).
- **Demo data**: a synthetic Jan–Jul 2026 history workbook and an XLSX card statement (Import → Historical workbook → “Load demo history”).

**Correction 1: generic statement interpretation**
- **Column analysis** (`src/lib/finance/columns.ts`): each column is scored by its header **and** its values (dates, amounts, debit/credit tokens, currencies, how varied the text is). There is no positional fallback. A DEBIT/CREDIT column is always a *direction* column, never the date or description.
- **Header row** is detected below metadata lines. The **delimiter** (`,` `;` tab `|`) is chosen by consistency. Quoted fields, trailing empty fields, Excel dates, time suffixes, 1-digit days and months, and month-name dates are handled.
- **Three amount layouts:** a single signed amount; separate debit and credit columns (a `0.00` in the other column counts as empty); or an unsigned amount plus a direction column. Currency symbols and DR/CR suffixes are understood.
- **Sign convention** is inferred from evidence. Running balances (in either row order), a direction column, or unanimous bank transaction types settle it outright. Description words only produce a suggestion the user must confirm. A sign that contradicts its row's debit/credit marker is a row error, never silently reversed.
- **Date format** is checked across all date columns at once. The country only *recommends* a format; an ambiguous format needs an explicit choice. The `onBlur` confirmation is removed.
- **Posting-date-only statements:** the user confirms using posting dates as transaction dates, and each row records `dateSource: "posting"`.
- **Saved mappings** carry their header signature. They are reused only when the headers match, every value reads cleanly and no hard sign evidence contradicts them. Demo mappings are never applied to unfamiliar files.
- **Multi-file queue:** files and individual workbook sheets are analysed independently, each with its own account, column roles (showing sample values), required decisions and normalised preview. Files can be imported one at a time or with "Import all ready".
- **Bank-provided data** (transaction type, category, memo, reference, currency) is kept on each transaction for Correction 3.
- **Compatibility fixtures** in `fixtures/real-world-layouts/`: 9 layouts with synthetic content, with expected totals computed independently of the importer.

## Key files (Phase 2)

| Path | Purpose |
|---|---|
| `src/lib/finance/analytics.ts` | Month figures, scopes, trends, matrix, comparison, drill-through |
| `src/lib/finance/workbook.ts`, `src/lib/files/xlsx.ts` | XLSX decoding, summary-row detection, historical mapping |
| `src/lib/reports/` | Report model + validation, Excel writer (ExcelJS), PDF writer (jsPDF) |
| `src/components/screens/{dashboard,master-data,reports}.tsx`, `src/components/finance/historical-import.tsx` | UI |
| `scripts/generate-history-workbook.ts` | Synthetic XLSX fixtures |

New dependencies: `exceljs`, `jspdf`, `jspdf-autotable`. All are loaded on demand. `npm audit` reports a moderate advisory in `uuid` (<11.1.1), which comes in through `exceljs`. The only fix offered is `npm audit fix --force`, a breaking change, so it was not applied.

## Test results (last full run)

lint ✅ · typecheck ✅ · unit 96/96 ✅ (27 new real-world layout tests, all run without saved mappings) · build ✅ · Playwright 18/18 ✅ desktop and mobile (36/36 with `--repeat-each 2`). The new browser test uploads three previously unseen layouts at once. The acceptance and deduplication tests still pass.

Limitations: date formats are limited to the 8 supported patterns, and 2-digit years are not supported. Each account keeps only its most recent confirmed mapping. Account discovery, personal workspaces and classification from bank types are Corrections 2 and 3.

## Remaining (per RELEASE_SCOPE.md)

- Text-based PDF statement import was not built; it was optional (“only if straightforward”).
- **Phase 3:** onboarding, add and remove local profiles, backup and restore. Money Owed and Bills & Obligations are permanently out of scope; the existing screens and export sheets are removed at frontend integration.
- **Phase 4:** UI polish, regression, mobile checks, Vercel deployment, demo script.
