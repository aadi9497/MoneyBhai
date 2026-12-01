# Project status

_Last updated: 2026-12-01 · MoneyBhai 2.0 Phase 1B.2 (transaction intelligence) in progress · branch `claude/phase-1b2-transaction-intelligence`_

## Package B (Phase 1C) — secure personal intelligence 🟡 (offline foundations; branch `claude/package-b-secure-intelligence`)

Plan and owner setup: [PACKAGE_B_PLAN.md](PACKAGE_B_PLAN.md). Privacy evaluation: [PRIVACY_SANITISATION.md](PRIVACY_SANITISATION.md).

| Built and tested offline | Tests |
|---|---|
| Privacy layer: identifiers with check digits, multilingual personal names, pseudonyms, payload minimisation, residual scan | `tests/privacy.test.ts`. Held-out recall 28/28; 3/38 business false positives recorded |
| Supabase migration (profiles, members, consents, budget, request log, encrypted snapshots; RLS; atomic budget functions; snapshot compare-and-swap), executed in PGlite | `tests/supabase-foundation.test.ts` |
| Consent model, provider eligibility, Supabase JWT verification (jose), budget maths, the server gate for personal-data AI (not wired) | `tests/private-gate.test.ts` |
| Client-side encryption (AES-256-GCM, PBKDF2 600k, HKDF recovery key), recovery kit, passphrase change and rotation, sync planner | `tests/encryption-sync.test.ts` |

Not activated: no Supabase project, no personal-data AI, no billing, no real data.

## Milestone: Package A (Phases 1A–1B.2) production-accepted and CLOSED ✅ (owner, 2026-12-01)

| | |
|---|---|
| Merge | PR #10 → `main` (`9f12847`); Vercel Production deployed |
| Live Gemini connection | 8/8, 1,093 ms |
| Classification | Synthetic Profile A with the Spanish statement: 6/6 imported and classified. Three AI proposals bulk-accepted; refund and card repayment confirmed individually. EUR amounts and dates preserved; no AUD conversion invented; November remains unapproved |
| Personal-profile security smoke test | **Passed**: a non-demo personal profile showed Local mode and stated that private-data AI processing is disabled |
| Observation | The cached provider-connectivity badge stayed visible under the local-only personal profile. Provider connectivity is now separated from profile-specific authorisation (Package B UI: "AI provider" vs "This profile") |
| UX observations recorded | (1) All Transactions labels a rule-based item "Your decision": provenance is retained (`user_rule` plus rule id); `layerOf()` groups confirmed rules with user decisions. (2) Classification completion is not distinguished from pending currency conversion. Both are planned for the UX package (PACKAGE_B_PLAN §3.1) |

## Phase 1B.2 — transaction intelligence ✅ (development record)

Design, payloads, security and evaluation: [TRANSACTION_INTELLIGENCE.md](TRANSACTION_INTELLIGENCE.md).

| | |
|---|---|
| Operation | `classify_transactions`: merchant type, economic type, category or subcategory, evidence, uncertainty, review status, clarification question and options — for approved synthetic transactions in an **unchanged approved synthetic profile context** only |
| Boundary | server rebuilds and verifies every model-bound field (fixture, account, context, profile snapshot, history, each transaction); results are bound to the request hash and to unchanged, still-open transactions |
| Review | proposals (bulk acceptance allowed) · material items need explicit confirmation · unresolved items stay open with the AI's question and options · every acceptance is a one-time decision, never a rule · the monthly approval gate is unchanged |
| UI | Settings → *Synthetic AI classification profiles* (A, B, C); Monthly Reconciliation → Classify: explicit AI action, results and review cards; All Transactions and the editor: *Rule* · *Your decision* · *AI proposal · live AI / cached AI* · *Needs you* |
| Ground truth | 62 hand-written synthetic transactions across 6 statements (ES benchmark, US, IN, UK, DE, held-out with prompt injection); 24 held out; 3 profile contexts; 8 evaluation runs |
| Tests | **428 unit** (53 new) · **70 end-to-end** (8 new, desktop and mobile) · **5 financial acceptance** · lint, typecheck and build clean, on the final code |
| Evaluation 2 (revised) | 8/8 runs answered, 8 requests, 2.6–3.8 s each, ≈ USD 0.022. Held-out category **17/17**. Raw type 61/61; raw category 54/54. Ambiguous items held for the user 21/21; 0 bulk-eligible. Rule compliance 4/4. 173/173 security checks. Unnecessary questions 2/51 |
| Offline evaluation | `npm run ai:classification-eval -- --dry-run` (ground-truth mock): all targets met. This checks the harness, not a model |
| Live evaluation | 8 requests to `gemini-3.1-flash-lite`: 7 answered; 1 **provider timeout** (held-out × profile C), not retried, as authorised. Tokens 13,365 in / 10,188 out; ≈ USD 0.019 for the answered requests (upper bound ≈ USD 0.029). This is development expenditure, separate from the USD 5 per profile per year budget |
| Live results | Raw economic type 54/54. Raw category 46/47. **Held-out category accuracy 16/17 (94.1%)** on answered instances. Rule compliance 4/4. Material items confirmed 10/10. 0 fabricated, altered or unauthorised items. All 170 security, privacy and record checks passed. Spanish benchmark: repayment and refund confirmed, never income |
| Correction | Plain proposals for unidentified or multipurpose merchant types now need confirmation. Answer options show their real type. Validated by replaying the recorded replies only |
| Evidence | `docs/evidence/phase-1b2-live-eval-2026-12-01*.json` |

## Milestone: Phase 1B.1 complete and accepted — production statement analysis verified ✅

| | |
|---|---|
| Merge | PR #9 → `main`, production commit `1ca7ba3`; Vercel deployment Ready |
| Production | https://money-bhai.vercel.app/ · model `gemini-3.1-flash-lite` |
| Verification | Live Gemini statement analysis of `es-tarjeta-cargo-abono.csv` (owner, on production) |
| Columns and confirmations | All five column meanings identified. Three material assumptions were presented for confirmation: date format confirmed `DD/MM/YYYY`; transaction date `Fecha operación`; CARGO = money out, ABONO = money in |
| Import | All six transactions normalised and imported into the November 2026 draft. Money in EUR 1,024; money out EUR 86. Every description, date and signed amount verified in All Transactions |
| State | The monthly report remains unapproved |
| Regression baseline | 375 unit · 62 end-to-end · 5 financial acceptance |

## Milestone: Phase 1A complete and approved — production live AI verified ✅

| | |
|---|---|
| Merge | PR #8 → `main`, merge commit `0440081`; Vercel deployment Ready |
| Production | https://money-bhai.vercel.app/ |
| Model | `gemini-3.1-flash-lite` (existing Gemini API key reused) |
| Production connection test | **Live AI verified**: 8/8 synthetic merchants correctly classified; 1,115 ms; 461 input / 325 output tokens; MoneyBhai's keyword rules recognised 0/8 |
| Regression baseline at merge | 313 unit tests, 50 end-to-end tests, 5 financial acceptance tests — all passed |

## Phase 1B.1 — intelligent statement structure identification and normalisation ✅ (accepted; PR #9 merged — development record)

**Final live evaluation (2026-12-01, owner-authorised, cap USD 0.05):** revised prompt, schema, canonical verification and full redaction.
- Raw model interpretation **7/8** (the Spanish date ambiguity was not flagged by the model; MoneyBhai asked).
- Transaction level after legitimate confirmations **8/8**; aggregate **8/8**; privacy findings **0**.
- 11 requests: 8 initial plus 3 single retries after Google 503/timeout. 16,659 input + 6,578 output tokens, ≈ USD 0.014.
- The German value-date error is fixed at the model level.
- Details: [STATEMENT_INTELLIGENCE.md §12](STATEMENT_INTELLIGENCE.md) and `docs/evidence/phase-1b1-final-live-eval-2026-12-01.json`.


Branch `claude/phase-1b-statement-intelligence` (from `main@0440081`). See [STATEMENT_INTELLIGENCE.md](STATEMENT_INTELLIGENCE.md).

- **Root issue fixed.** The tabular AI button no longer sends a server dataset id. It sends the **uploaded file's own** sanitised structure (`approved_fixture` origin), and the server verifies the file fingerprint and every row against a generated allowlist of approved synthetic fixtures before any model call. `runDemoOperation` refuses this operation.
- **New AI operation `identify_statement_schema`.** It proposes column roles, amount/date/number/currency conventions, row types and open questions. The output is structured JSON, enforced natively and with zod.
- **Deterministic verification of every proposal against the whole file.** Date formats, digit grouping, sign evidence, indicator values, currency and non-transaction rows are all checked. The file overrules the model. The user confirms what the file cannot prove; nothing is used before that.
- **Application and reconciliation.** The existing `applyMapping` / `extractTabular` apply the confirmed mapping. A reconciliation accounts for every row and re-reads every amount from its source cell. The audit trail records that the mapping was AI-proposed and user-confirmed.
- **UI (Upload step).** Clear labels for:
  - live AI schema analysis, AI-proposed, user-confirmed and cached results;
  - failed AI with nothing changed, and local deterministic analysis;
  - unavailable for personal profiles or unapproved files.
- **Boundary.** Synthetic demo profile only, and approved synthetic fixtures only (server-verified). Personal profiles and every other file stay local.
- **Tests (mocked model; not evidence of live intelligence):** 62 unit tests in `tests/statement-schema.test.ts`, covering transaction-level checks, the replay of the recorded live replies and the adversarial boundary. The e2e tests are `e2e/ai-schema.spec.ts` and `e2e/ai-results.spec.ts`, on desktop and mobile. **Final regression (after the review corrections):** lint ✅ · typecheck ✅ · build ✅ · unit **375/375** · financial acceptance **5/5** · e2e **62/62** (desktop + mobile).
- **Final review corrections:**
  - complete redaction of identifiers;
  - a server-side canonical rebuild with exact verification of every model-bound field;
  - the browser refuses unapproved uploads itself, and results are bound to their file and account;
  - a `value_date` role;
  - hand-written transaction-level expectations;
  - the text/PDF AI demo restricted to the built-in sample.
  See [STATEMENT_INTELLIGENCE.md §10–11](STATEMENT_INTELLIGENCE.md).
- **Live evaluation (owner-approved, 2026-12-01):** 8 real `gemini-3.1-flash-lite` requests on the synthetic fixtures.
  - 7/8 fully correct on the strict per-field score; every fixture reconciled to its exact totals after confirmation.
  - Miss: German value date taken as the transaction date. That is now always asked when the two dates differ.
  - 16,262 input / 6,563 output tokens.
  - Details: [STATEMENT_INTELLIGENCE.md §9](STATEMENT_INTELLIGENCE.md) and `docs/evidence/phase-1b1-live-eval-2026-12-01.json`.

## MoneyBhai 2.0 — Phase 0 ✅ (accepted) · Phase 1A ✅ (complete; record of the development work)

- **Phase 0:** repository audit and plan, [V2_PHASE0_AUDIT.md](V2_PHASE0_AUDIT.md). The owner accepted it as the baseline. The 2.0 scope and owner decisions are in [RELEASE_SCOPE.md](RELEASE_SCOPE.md).
- **Phase 1A:** [RUNTIME_AI.md](RUNTIME_AI.md) → "Gemini adapter" and "AI connection test".
  - **Gemini adapter repaired.** Invalid keys (Google's 400 `API_KEY_INVALID`) are reported as such instead of "could not be reached". Missing key, permission, unavailable model, billing/region, quota, timeout, network, provider outage and invalid replies are separate classes, each with MoneyBhai's own message.
  - **Model.** The default is `gemini-3.1-flash-lite` and stays configurable. Gemini 3 keeps the default temperature.
  - **Connection test.** The protected **Test AI connection** in Settings → AI assistance (`POST /api/ai/diagnostics`) and `npm run ai:connection-test` make one real call. It is a synthetic multilingual merchant-classification task that a mock, a replayed answer or MoneyBhai's keyword rules cannot pass. There is no fallback.
  - **Settings panel.** It shows provider, model, whether a key is configured, verified or not, the last success, the failure reason and action, latency, tokens, and live vs nothing-substituted.
  - **Tests (this branch):**
    - lint ✅ · typecheck ✅ · build ✅;
    - unit **313/313** ✅ (281 baseline + 32 new);
    - Playwright **50/50** ✅ (42 baseline + 8 new, desktop + Pixel 7).
  - **Live API:** a real call with a deliberately invalid key returned Google's `API_KEY_INVALID`, which is now reported as `invalid_credentials`. That call went through both the script and the built server's `/api/ai/diagnostics`.
  - **Live verification (2026-12-01):** `npm run ai:connection-test:proxy` in the MoneyBhai cloud environment, with the owner's key injected by the network proxy (never on the machine), made one real call. Result: **Live AI verified**.
    - Google reported the served model as `gemini-3.1-flash-lite`.
    - 8/8 synthetic merchants classified correctly (7 needed), nonce echoed, every item answered once, valid categories. MoneyBhai's keyword rules recognised 0/8.
    - Latency 6,217 ms; 461 input and 324 output tokens; no thinking tokens reported.
    - Google's model metadata (`models.get`): version `3.1-flash-lite-05-2026`, `generateContent` supported, thinking supported.
  - **Proxy-injected keys:** the proxy adds `x-goog-api-key` only when the request has none, and Node's built-in `fetch` uses the proxy only with `NODE_USE_ENV_PROXY=1`. So proxy mode sends no key header and the script requires that setting. Without injection the call fails, so it cannot pass.
  - **Not verified:** Vercel production. It has no key configured, and nothing was deployed.
- **Model facts** were checked on Google's official pages (now served from aistudio.google.com) on 2026-12-01:
  - `gemini-3.1-flash-lite` is Stable, supports structured outputs and thinking, with 1,048,576 input / 65,536 output tokens.
  - The free tier is free of charge and "Used to improve our products: Yes". The paid tier is $0.25 per 1M input and $1.50 per 1M output (including thinking), "No".
  - Access to 2.5 models is limited to past users.
  - `responseJsonSchema` is the documented structured-output field.
- **Not in 1A (by decision):**
  - AI on uploaded or personal data (1B/1C);
  - authentication and a durable budget ledger (1C);
  - navigation changes;
  - other provider adapters.

## Frontend integration — five-tab app on the reconciliation skill ✅ (verified locally; not deployed)

The old Phase 1–2 screens have been replaced. These included Review Centre, Import, Dashboards, Master Data, Reports, Money Owed, Bills and Ask. The app now has **five tabs**: Overview, Monthly Reconciliation, All Transactions, Rulebook and Settings. Each one calls the verified skill library (`src/lib/reconciliation/`), so the app, the CLI and the tests share one implementation of every financial rule.

- **Profiles** (`src/lib/app/state.ts`): one skill `Workspace` per local profile in IndexedDB. **Start My Finances** creates an empty profile from dynamic onboarding. **Explore Demo** creates an isolated synthetic AUD profile (custom Hobbies category, no housing) that can be reset. Backup and restore validate every workspace before anything is replaced.
- **Monthly Reconciliation:** month selection → documents (several CSV/XLSX/text-PDF/TXT files at once, pasted rows, manual entries with an "assigned accounting date" option) with confirmed column roles, date formats, signs and posting dates. Nothing ambiguous is previewed as if confirmed. Then sources and coverage (no activity, accepted gaps, new accounts, completeness gate) → mandatory questions (housing only when housing exists) → grouped transaction questions → an editable itemised preview (all categories including zero ones; Other Entries; investments; transfers; personal amounts; exclusions; date-basis markers; 17 validation checks) → explicit, hash-checked approval → revisions that keep the approved version official until re-approved or cancelled.
- **Overview:** approved ledger only. KPIs, charts, categories, a matrix, comparison, calculated insights, and filters (lifetime/year/month/range, account, category). **Excel** is the skill's validated consolidated workbook. **PDF** is built from the same Overview model. There are no Money Owed, outstanding or Bills sections.
- **All Transactions:** search and filters, evidence, a classification editor (scope this/month/permanent with explicit confirmation), exact personal or housing amounts, Other Entries reporting, FX amounts, exclusion with a reason, bulk category and exclusion, manual entries. Approved rows are read-only.
- **Rulebook:** categories (add, subcategory, rename, redefine, merge, archive; Rent and Miscellaneous protected), a structured rule builder, rules in your own words (guidance only), archive, and turning off rules created from corrections.
- **Settings:** profile facts, housing and cash policy, accounts, income sources, AI status and privacy, backup and restore, restoring months from a MoneyBhai workbook, demo reset and profile deletion (with confirmation dialogs), and a local-storage explanation.
- **Optional AI:** `/api/ai` status is fetched once. With nothing configured the top bar shows **"Local mode — no external AI provider configured"**. "Ask AI" controls exist only in the synthetic demo. Live requests need the server-side owner access code (`MONEYBHAI_AI_ACCESS_CODE`); without it the server answers with the manual fallback. No screen sends private data. The `runtime` route export was removed (it is incompatible with `cacheComponents`).

**Tests (actual, this branch):** lint ✅ · typecheck ✅ · unit 212/212 ✅ · build ✅ (no environment variables) · Playwright **16/16** ✅ (8 specs × desktop + Pixel 7), and **32/32** with `--repeat-each 2`. The two approved live months were re-checked with the current code. Test User A (2026-10) and Test User B (2026-09) reproduce their approved preview hashes `a4f22e1b81bf0c05` and `afe7986890e7b04b`, and pass all ledger checks and 13/13 workbook checks.

**AI workflow and grounding corrections (after PR #4):**
- AI classification and questions are offered only at the steps the workflow allows, and the app explains any missing prerequisite. A revision now counts as a draft for AI purposes.
- AI insights are grounded in the approved overview model: metric references, claim checks, a server-side synthetic replay with a hash match, and invalidation by context. See [RUNTIME_AI.md](RUNTIME_AI.md).

**Live AI status:** not verified with a model; no valid provider credential had been configured. Everything above was verified in local mode. See Phase 1A below.

**Not done / known limits:**
- Scanned (image) PDFs are not supported (no OCR); the app says so.
- An engine rule created from a correction can be turned off but not edited in place.
- `npm audit`: 2 moderate findings, both GHSA-w5hq-g745-h8pq in `uuid@8.3.2` via `exceljs@4.4.0`. The bug is a missing bounds check when a caller passes its own buffer to v3/v5/v6. `exceljs` only calls `uuid.v4()` without a buffer (conditional-formatting ids), so the vulnerable path is unreachable in MoneyBhai. The only offered fix (`--force`) downgrades `exceljs` to 3.4.0, a breaking change, so it was not applied.
- The skill CLI's local audit file `reconciliation.json` still has a legacy `outstanding` block (receivables/payables, always from the engine's shared-expense records). No app screen, Excel workbook or PDF shows it; removing it changes the skill's output contract and is left for the owner to decide.
- Records are per browser; there is no sync (v2.0).

Screenshots (synthetic demo, desktop and mobile): `docs/screenshots/`.

## Historical workbook migration (feature branch `claude/historical-migration`)

A wizard at `/migrate` imports an existing Excel tracker in the browser, with no AI and nothing uploaded. Its entry points are "Import existing finances" in first-time onboarding and Settings → Your data. It reuses the existing historical import, approval, rule engine and reports; see [HISTORICAL_MIGRATION.md](HISTORICAL_MIGRATION.md). The flow:
1. Inspect the workbook and choose each sheet's role.
2. Map the columns, with signs and ambiguous dates chosen explicitly.
3. Map type and account labels.
4. Migrate categories (keep, map or nest, with a preview).
5. Dry run with the checks: summary rows excluded, totals compared, fractional amounts confirmed, overlaps and duplicates guarded.
6. Import as draft historical months.
7. Itemised review and explicit batch approval.
8. Rules from written text and from consistent patterns, activated only on approval.
9. Reconcile the next month, with a summary of where each classification came from.

A category-only migration is also available.

**Tests:** unit `tests/migration.test.ts` (14), `tests/rule-precedence.test.ts` (8) and `tests/editable-reconciliation.test.ts` (15); Playwright `e2e/migration.spec.ts` (4 journeys) and `e2e/reconciliation-editing.spec.ts` (ambiguous history resolved across months, then September housing reconciled, edited and approved), each on desktop and mobile. All use synthetic workbooks and statements.

**Acceptance-test fixes:** every decision before approval is editable or undoable. Housing amounts are structured per expense and linked to their payments, so nothing is counted twice. Each answer shows whether it has been applied. Approval blockers are listed with expected and actual amounts and a Resolve action. Saved records from earlier versions are repaired on load. See "Editing, housing amounts and approval blockers" in [HISTORICAL_MIGRATION.md](HISTORICAL_MIGRATION.md).

## Backend-first phases (2026-11-28 → 2026-11-29)

- **Phase 1 — reconciliation skill:** `moneybhai-financial-reconciliation` (`.claude/skills/`, `src/lib/reconciliation/`, `npm run skill`). See [RECONCILIATION_SKILL.md](RECONCILIATION_SKILL.md). Two live acceptance reconciliations by independent users were approved.
- **Phase 2 — runtime AI:** `src/lib/ai/` provider interface, Gemini adapter, six operations, server-enforced demo mode. See [RUNTIME_AI.md](RUNTIME_AI.md).
- Generalisation audit: [GENERALISATION_AUDIT.md](GENERALISATION_AUDIT.md).

**Pending — historical import phase** (owner-requested, deferred):
- Handling formula-generated transaction values (amounts computed by formulas in transaction rows).
- User-approved rounding of historical half-cent amounts (results of split formulas that are not whole cents) — only with the owner's stated amount per row (`confirmedAmounts`).
- Normalising insignificant Excel floating-point artefacts — only with the owner's confirmation per row; never automatic.
- Historical account mapping (workbook account labels → profile accounts, including a generic "credit card" label and a travel card whose currency is unconfirmed).
- Refund classifications for negative historical rows.
- Potential duplicate income entries (same date and amount labelled in different months).
- Consolidated historical review and approval (one review of all imported draft months, with an explicit approval naming every month).

## Remaining (per RELEASE_SCOPE.md)

- **Phase 4:** the owner reviews the PR, then deploys to Vercel Hobby ([DEPLOYMENT.md](DEPLOYMENT.md)), optionally configures live AI for the demo, and runs the manual acceptance checklist.
