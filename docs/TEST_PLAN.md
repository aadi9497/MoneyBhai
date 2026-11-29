# Test plan

Run everything with `npm run verify` (lint → typecheck → unit → build → e2e).

## Mandatory acceptance test (spec §27) — ✅ automated twice

Fixture: `fixtures/synthetic/acceptance/`. This holds a checking CSV (rent
1,000; card repayment 500; investment 400; reimbursement +60; salary +3,000)
and a card CSV (repayment credit −500; restaurant 180, of which the user's exact
share is 60; groceries 80; refund −20). `expected-results.json` records the user decisions and the expected
values in minor units.

| Expected | Value | Engine test | UI test |
|---|---|---|---|
| Food / Household / Rent | 60 / 60 / 1,000 | ✅ | via totals |
| Total expenses | 1,120 | ✅ | ✅ |
| Income | 3,000 | ✅ | ✅ |
| Net savings | 1,880 | ✅ | ✅ |
| Savings rate | 62.67% | ✅ | ✅ |
| Investments | 400 | ✅ | ✅ |
| Other Entries – Received (Priya's 60, not income) | 60 | ✅ | ✅ |
| Card repayment adds no spending (both sides) | 0 | ✅ | — |
| Reimbursement adds no income and no second expense reduction | 0 | ✅ | — |
| Re-import changes nothing (same file, same rows in a new file, after approval) | — | ✅ | ✅ |
| Approved snapshot totals equal the draft | — | ✅ | ✅ |
| State survives reload | — | — | ✅ |
| Overview, Excel workbook and PDF show the same approved figures | — | — | ✅ |
| Downloaded workbook restores the month exactly into another profile | — | ✅ | ✅ |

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
| Closed months retain approval history | ✅ | engine: reopen → v1 and v2 |
| Rules created later never change approved months | ✅ | engine |
| Historical imports do not duplicate | ✅ | skill tests; MoneyBhai workbook restore round-trip (e2e) |
| Dashboard, Excel and PDF totals agree | ✅ | `tests/reports.test.ts`; acceptance e2e reads the downloaded files |
| Demo mode cannot send emails or Calendar events | ✅ by construction | no network-sending code exists; hygiene test blocks POST code paths |
| Cross-profile isolation | ✅ | e2e: demo vs personal profile, second profile, backup/restore |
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
- `e2e/shell.spec.ts`: first-run choices; the five tabs (and nothing else) on desktop and mobile; every route loads with no console errors and no sideways scrolling; no Money Owed/Bills/receivable wording; removed routes return 404; "Local mode" status.
- `e2e/acceptance-workflow.spec.ts`: the mandatory acceptance month through the UI (above), including the unproven-sign question, re-import, an exact personal share set in the editable preview, explicit approval, the Overview, Excel and PDF, locked approved rows with evidence, reload, and a workbook restore into a fresh profile.
- `e2e/demo.spec.ts`: Explore Demo opened from a device that already has a personal profile; posting-date-only CSV; a text wallet statement with a prompt-injection line (shown, never read as a transaction); no housing questions; nine decisions including a permanent rule; preview figures; approval; isolation from the personal profile; demo reset.
- `e2e/profiles.spec.ts`: a JPY profile with no housing and a custom category; pasted rows whose date format and sign must be confirmed; a manual cash entry; a structured rule; a revision that is cancelled, then one re-approved as version 2; backup, a second profile, then restore.
- `e2e/ai-endpoint.spec.ts`: with no provider, `/api/ai` reports local mode, returns no live result for demo or private requests, never echoes private input, rejects malformed requests with 4xx; the app works fully when the status request fails (503).
