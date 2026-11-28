# Project status

_Last updated: end of Phase 2 · branch `claude/tender-bell-skt25j`_

## Done

**Phase 1** — CSV import, deterministic classification, deduplication, shared expenses and settlements, Review Centre, monthly approval with immutable versions, manual entries, settings, two synthetic demo profiles in IndexedDB.

**Phase 2**
- **Dashboards** (`/insights`): monthly, yearly and lifetime views. Shows income, expenses, savings, savings rate, investments, receivables and payables, a category breakdown, income vs expenses, monthly and cumulative savings, month-on-month comparison and a month × category matrix. Filters: period, account and include drafts. Every figure and chart drills through to its transactions. Approved months use their snapshot; draft months are shown only when you include them, and are badged and drawn hatched.
- **Master Data** (`/master-data`): every approved transaction, searchable, filterable by month range, account, type and category, with live totals.
- **Excel import**: `.xlsx` statements use the existing mapping, preview and duplicate flow, with a sheet picker. Historical workbooks have sheet selection, column mapping, type, category and account label mapping, and a personal-share column. Totals rows (formula cells or `Total`/balance labels) and summary sheets are never imported; stated totals are checked against the rows. Duplicates are prevented by per-sheet fingerprints, content IDs and closed-month locks. Workbook classifications sit at precedence 2b. After import you explicitly confirm coverage and the month-end checks, then approve.
- **Excel export**: Summary, Category Matrix, Master Data, Income, Other Entries, Outstanding Money, Bills & Obligations (a note until Phase 3), Assumptions & Rules with validation, and one expense sheet per approved month. Totals rows are formulas.
- **PDF BI report**: KPIs, charts, category breakdown and matrix, trends, savings, investments, outstanding money and validation.
- Reports use approved months only and are refused unless all validation checks pass (ledger = snapshot per month, Summary = Master Data, matrix = expenses, sheet totals = lifetime).
- **Demo data**: a synthetic Jan–Jul 2026 history workbook and an XLSX card statement (Import → Historical workbook → “Load demo history”).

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

lint ✅ · typecheck ✅ · unit 69/69 ✅ (including dashboard = ledger = Excel = PDF reconciliation) · build ✅ · Playwright 16/16 ✅ desktop and mobile (48/48 with `--repeat-each 3`). The acceptance test still passes.

## Remaining (per RELEASE_SCOPE.md)

- Text-based PDF statement import was not built; it was optional (“only if straightforward”).
- **Phase 3:** onboarding, add and remove local profiles, bill checklist (which fills Bills & Obligations), backup and restore, Money Owed improvements.
- **Phase 4:** UI polish, regression, mobile checks, Vercel deployment, demo script.
