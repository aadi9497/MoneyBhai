# Project status

_Last updated: end of Phase 1 · PR: https://github.com/aadi9497/MoneyBhai/pull/1 · branch `claude/relaxed-euler-vnyjho`_

## Done (Phase 1)

CSV import on the device (mapping, preview, saved mappings, balance check) ·
deterministic classification with rule precedence and three correction scopes ·
deduplication (fingerprints, content IDs, possible-duplicate review) ·
refunds, transfers, card repayments, investments, cash policy, FX confirmation ·
shared expenses (equal, exact, percentage), receivables, payables, settlements, waivers, reimbursements ·
Review Centre (10 issue kinds and month-end questions) ·
monthly approval with immutable snapshots, reopen and versions · approved master ledger view ·
manual entries · settings (accounts, categories, income sources, policies, rules, audit, Reset Demo) ·
two synthetic demo profiles persisted in IndexedDB · responsive shell.

## Key files

| Path | Purpose |
|---|---|
| `src/lib/money.ts`, `src/lib/dates.ts` | Exact money and strict dates |
| `src/lib/finance/` | Engine: `csv`, `classify`, `reconcile`, `shared`, `actions`, `state`, `types` |
| `src/lib/store/local-store.ts` | IndexedDB persistence (swap point for v2.0 cloud) |
| `src/components/providers/finance-provider.tsx` | App state, save status, sample loading |
| `src/components/screens/` | Overview, Import, Transactions, Review, Approve, Money Owed, Settings |
| `src/lib/navigation.ts` | Screens, phases, deferred flags |
| `scripts/generate-demo-fixtures.ts`, `fixtures/synthetic/` | Synthetic data and the acceptance fixture |
| `tests/`, `e2e/` | Vitest and Playwright |

## Test results (last full run)

lint ✅ · typecheck ✅ · unit 57/57 ✅ · build ✅ · Playwright 12/12 ✅
(36/36 with `--repeat-each 3`). The mandatory acceptance test passes in the
engine and in the UI on desktop and mobile.

## Remaining (per RELEASE_SCOPE.md)

- **Phase 2:** dashboards (monthly, yearly, lifetime), category matrix, master ledger, Excel import (statements and historical workbooks), Excel export, PDF BI report; text PDF only if easy.
- **Phase 3:** onboarding, add and remove local profiles, bill checklist, backup and restore, Money Owed improvements (such as reimbursement match suggestions).
- **Phase 4:** UI polish, regression, mobile checks, Vercel deployment, demo script.

Deferred to v2.0: see RELEASE_SCOPE.md.
