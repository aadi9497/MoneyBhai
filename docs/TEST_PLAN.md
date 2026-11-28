# Test plan

Run everything with `npm run verify` (lint → typecheck → unit → build → e2e).

## Mandatory acceptance test (spec §27) — ✅ automated twice

Fixture: `fixtures/synthetic/acceptance/`. This holds a checking CSV (rent
1,000; card repayment 500; investment 400; reimbursement +60; salary +3,000)
and a card CSV (repayment credit −500; restaurant 180; groceries 80; refund
−20). `expected-results.json` records the user decisions and the expected
values in minor units.

| Expected | Value | Engine test | UI test |
|---|---|---|---|
| Food / Household / Rent | 60 / 60 / 1,000 | ✅ | via totals |
| Total expenses | 1,120 | ✅ | ✅ |
| Income | 3,000 | ✅ | ✅ |
| Net savings | 1,880 | ✅ | ✅ |
| Savings rate | 62.67% | ✅ | ✅ |
| Investments | 400 | ✅ | ✅ |
| Outstanding receivables | 60 | ✅ | ✅ |
| Card repayment adds no spending (both sides) | 0 | ✅ | — |
| Reimbursement adds no income and no second expense reduction | 0 | ✅ | — |
| Re-import changes nothing (same file, same rows in a new file, after approval) | — | ✅ | ✅ |
| Approved snapshot totals equal the draft | — | ✅ | ✅ |
| State survives reload | — | — | ✅ |

- Engine: `tests/acceptance.test.ts`
- UI: `e2e/acceptance-workflow.spec.ts`, on desktop and Pixel 7 Chromium

## Additional tests (spec §27) — status

| Requirement | Status | Where |
|---|---|---|
| Duplicate imports prevented | ✅ | engine: Deduplication; acceptance re-import |
| Legitimate identical purchases retained | ✅ | engine; demo-fixtures (same-day coffees) |
| Missing source coverage detected | ✅ | engine: Monthly approval; demo-fixtures |
| Unresolved material questions block approval | ✅ | acceptance; engine |
| Unknown currency conversions flagged | ✅ | engine: Currency |
| One-time corrections not permanent | ✅ | engine: Rule precedence |
| Splits reconcile exactly after rounding | ✅ | engine: Shared expenses; money tests |
| Partial settlements reduce balances | ✅ | engine |
| Full settlements stop reminder eligibility | ✅ | engine (`isReminderEligible`) |
| Payable settlements not counted twice | ✅ | engine |
| Closed months retain approval history | ✅ | engine: reopen → v1 and v2 |
| Rules created later never change approved months | ✅ | engine |
| Historical imports do not duplicate | 🟡 | CSV re-import covered; workbook import is Phase 2 |
| Dashboard, Excel and PDF totals agree | 🟡 | Dashboard = approval = engine ✅; Excel/PDF are Phase 2 |
| Bills, checklists, due-date alerts | ⬜ | Phase 3 |
| Unapproved months do not send reports; scheduler idempotency | ⬜ | Phase 3 |
| Demo mode cannot send emails or Calendar events | ✅ by construction | no network-sending code exists; hygiene test blocks POST code paths |
| Cross-user and cross-profile isolation | 🟡 | Profiles are isolated in local state; RLS tests are Phase 3 |
| Original statements not uploaded | ✅ | no upload code path (hygiene test) |
| Secrets absent from the repository | ✅ | `tests/repo-hygiene.test.ts` |
| Invalid documents fail gracefully | ✅ | CSV row errors, size limits, invalid dates and amounts |
| Mobile workflows usable | ✅ | Playwright mobile project: all screens, no horizontal overflow, full acceptance flow |

## Other suites

- `src/lib/money.test.ts`: parsing without floats, currency exponents (USD, INR, JPY, KWD), no cross-currency maths, exact allocation.
- `src/lib/dates.test.ts`: strict formats, impossible dates rejected.
- `tests/engine.test.ts`: CSV mapping, normalisation, dedup, precedence, approval and locks, currency, shared expenses, housing, cash policy, manual entries.
- `tests/demo-fixtures.test.ts`: all 115 demo rows import cleanly and surface the documented edge cases.
- `tests/fixtures.test.ts`: fixtures match the generator byte for byte; fingerprints, row counts, parsable dates and amounts; no real-looking identifiers.
- `tests/repo-hygiene.test.ts`: no `.env` files, placeholder-only `.env.example`, no secret patterns, no upload code paths.
- `e2e/shell.spec.ts`: every route loads (200, h1, no console errors, no overflow), real 404, honest placeholders, navigation order, demo load and reset.
