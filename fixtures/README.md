# Synthetic fixtures

**Everything here is fictional.** People, employers, merchants, account digits
and amounts are invented. Never put real financial data in this folder.

Generated deterministically by `npm run fixtures:generate`
(`scripts/generate-demo-fixtures.ts`), which also copies the CSVs to
`public/samples/` for demo visitors. `tests/fixtures.test.ts` fails if the
files drift from the generator.

- `synthetic/demo/`: "Sam Demo", August–October 2026. A checking account (DD/MM/YYYY, debit/credit, running balance), a rewards credit card (ISO dates, transaction and posting dates, signed amounts, references) and a EUR travel card (semicolon-delimited, DD.MM.YYYY, decimal comma).
- `synthetic/acceptance/`: the mandatory acceptance fixture from spec §27, plus `expected-results.json`.
- `synthetic/manifest.json`: profiles, accounts, formats, file fingerprints, and 22 edge-case scenarios with row references. These include genuine identical purchases, a posting date in the next month, a prior-month refund, cashback, FX without a settlement amount, a shared dinner, a partial reimbursement, shared housing bills, own-account transfers and coverage gaps.
