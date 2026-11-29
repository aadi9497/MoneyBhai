# Generalisation and hardcoding audit

_Branch `claude/backend-first-reconciliation-skill`, after the first live
acceptance test. Scope: the reconciliation skill and references, the engine
(`src/lib/finance`), the skill library (`src/lib/reconciliation`), report
generation (`src/lib/reports`), storage and initial state, and the existing
frontend. No user data is quoted here._

**Verdict:** the engine and skill are generic. Nothing from the live test
user (names, employer, accounts, merchants, amounts, housing costs, rules or
decisions) is in production code, tests, fixtures, docs or git history. Six
backend generalisation defects were found and fixed with synthetic
regression tests (`tests/generalisation.test.ts`). The remaining findings are
frontend items, listed with the exact corrections needed at frontend integration.

## Exposure check (tracked files and all git history)

Searched every tracked file and every commit diff on all branches for the test
user's identifiers (names, employer, account endings, counterparties,
merchants, amounts, profile alias, email). **No exposure.** The only matches
are the repository owner's GitHub handle in the deployment docs and a
coincidental substring of a package-lock integrity hash. `moneybhai-workspace/`
and `moneybhai-documents/` are git-ignored; uploaded statements stayed outside
the repository.

## Backend findings fixed in this checkpoint

| # | Location | Existing behaviour | Assessment | Impact on a new user | Correction (done) |
|---|---|---|---|---|---|
| B1 | `src/lib/finance/classify.ts` `MERCHANT_KEYWORDS`, `knownMerchantCategory` | Built-in words matched as substrings: "RENT" matched CURRENT/PARENT, "RAIL" matched TRAIL, "METRO" matched METROPOLITAN | Generic intent, defective matching | Wrong automatic categories (e.g. a bank "current account" line proposed as Rent) | Whole-word matching (plural / "-y" endings allowed); generic fuel words added; still precedence 6 and overridable |
| B2 | same table | Fictional demo merchants (from the synthetic fixtures) mixed into the production keyword list | Not user-derived, but demo data leaking into personal workspaces | A real merchant sharing a fictional brand word would be auto-classified | Split into `DEMO_MERCHANT_KEYWORDS`, applied only when `profile.isDemo` |
| B3 | `classify.ts` learned + built-in categories | An archived category could still be proposed automatically | Defect | Expenses silently land in a category the user removed | `activeCategoryIds` in the classification context; archived categories are never proposed (the item is asked instead) |
| B4 | `classify.ts` `ownAccountByLast4` | Own accounts recognised only from the `XX1234` mask | Too narrow (one bank style) | Transfers to the user's own accounts become questions for many banks | Common masks: `XX1234`, `****1234`, `x1234`, `...1234`, `…1234`, `ending 1234`, `A/C X1234` — still only when the last four digits match a configured account |
| B5 | `src/lib/reconciliation/review.ts` gate, `workspace.ts` mandatory questions | The housing question (with a total) was mandatory for every user every month | Unwanted assumption | A user with no housing costs had to answer a housing question | Onboarding `housingExpenses` (the user's own list, default none) and `update_policy housingExpenses`. The question is required only when housing expenses are configured, the home is shared, or the month contains a Rent/Rent-subcategory expense; it names the user's own items. `housingQuestionApplies()` |
| B6 | `src/lib/finance/actions.ts` `upsertCategory`; `workspace.ts` category ops | All six foundation categories could only be renamed/redefined | Over-restrictive | Defaults were effectively immutable | Food, Transport, Shopping and Household can be archived or merged. Only Rent and Miscellaneous (`SYSTEM_CATEGORY_IDS`: used by the housing check and as the fallback for fees, cash and interest) stay protected, and they can still be renamed, redefined and nested |
| B7 | `src/lib/reconciliation/decisions.ts` `personal_share` | Housing check used the `rent` id only | Defect (from the previous checkpoint) | A Rent subcategory bill could get a non-housing personal amount | Uses the reporting category (`rent` or a subcategory) |
| B8 | `src/lib/finance/state.ts` | No reusable "new personal profile" constructor; only demo/acceptance builders | Gap for requirement 1 | Frontend onboarding would have to hand-build state | `newPersonalProfileState()`: empty profile (no accounts, income, mappings, rules, transactions, decisions, demo flag off); the skill's workspace creation now uses it |

Also from the live test, already fixed in `e906bb1`: personal amounts without
counterparties or money owed, Other Entries reporting separate from the
disposition, assigned accounting dates, and specific exclusion reasons.

## Verified legitimate (no change)

| Area | Location | Why it is reusable logic |
|---|---|---|
| Six default categories and definitions | `categories.ts`, `workspace.ts` `FOUNDATION_DEFINITIONS` | Editable defaults (rename, redefine, nest, archive/merge except the two policy categories); custom categories are fully supported |
| Statement mapping | `csv.ts`, `columns.ts`, `extraction.ts` | Column roles are inferred from headers and values; ambiguous dates, signs and posting-date-only files are asked, never guessed. Fixed `CHECKING_MAPPING`/`CARD_MAPPING` exist only for the synthetic demo profile |
| Source inventory | `workspace.ts` `ensureMonth` | Built from the user's own accounts; a missing statement is never zero activity |
| Income | `classify.ts` | Only user-designated sources with the user's keywords |
| Policy patterns (card repayments, P2P platforms, fees, rewards, refunds, interest, investments) | `classify.ts` `profilePolicy` | Generic, multi-country patterns. Anything uncertain becomes a question; every policy is overridable by corrections and rules |
| Carry-forward | engine, skill | No amount is carried between months. Housing and personal amounts are per transaction per month. Only *categories* are learned from approved months (precedence 6, transparent reason, overridable) |
| One-time corrections | `decisions.ts`, `classify-form.tsx` | Default scope `this`; a permanent rule needs an explicit choice (`confirmPermanent` in the skill, a separate radio option in the UI) |
| Profile isolation | `ProfileState` per profile; one workspace per person | Rules, categories and decisions are stored per profile (regression test added) |
| Money maths, validation | `money.ts`, `reconcile.ts`, `review.ts`, `outputs.ts`, `workbook.ts` | Integer minor units per ISO 4217 currency (tested with JPY, 0 decimals); no exchange rates; no balancing or plug entries anywhere; a statement balance mismatch is only accepted with the user's statement and adds no rows |
| Custom categories in reporting | `review.ts`, `outputs.ts`, `workbook.ts`, `reports/model.ts` | Category totals and matrices are built from the categories actually used |
| Historical import | `finance/workbook.ts`, `reconciliation/history.ts` | Header-based mapping confirmed by the user; months import as drafts; deferred items are listed in PROJECT_STATUS |
| Skill workbook | `reconciliation/workbook.ts` | No Money Owed or Bills & Obligations sheets (validated as forbidden) |
| CLI currency fallback | `scripts/moneybhai-skill.ts` (`inspect` without a workspace) | Display-only fallback when no account or profile exists yet; extraction always uses the account's currency |

## Frontend findings: corrections for frontend integration (not changed now)

| # | Location | Existing behaviour | Required correction |
|---|---|---|---|
| F1 | `src/components/providers/finance-provider.tsx` (initial state) and `src/lib/finance/state.ts` `initialAppState` | The app starts in demo profiles | First run creates no profile; onboarding creates one with `newPersonalProfileState()`. Demo profiles only when the user chooses the demo, labelled and never mixed with personal profiles |
| F2 | `finance-provider.tsx` demo statement loading (`SAMPLE_STATEMENTS`) | Filtered by demo profile id | Also require `profile.isDemo`; hide the action in personal profiles |
| F3 | `src/components/screens/money-owed.tsx`, `src/app/(app)/money-owed/page.tsx`, `src/lib/navigation.ts` (Money Owed entry), outstanding indicators on overview/dashboard/review/transactions screens | Money Owed is a live module | Remove the screen, the navigation entry and the indicators (owner: out of scope) |
| F4 | `src/lib/reports/excel.ts` (Outstanding Money and Bills & Obligations sheets, "owed" KPIs) and `src/lib/reports/pdf.ts` (owed figures, obligations list) | App exports include removed features | Reuse the skill's contracted workbook (`buildConsolidatedWorkbook`) or drop those sheets and sections; update e2e expectations |
| F5 | `src/components/finance/split-form.tsx`, `review.tsx` (SplitForm) | Splits require participants, create receivables, and default to the `food` category | Offer the `personal_share` adjustment (exact amount, reason, no counterparty); default to the transaction's own category, or none |
| F6 | `src/components/screens/settings.tsx` (archive control hidden for foundation categories) | No foundation category can be archived in the UI | Show archive/merge for every category except Rent and Miscellaneous (`SYSTEM_CATEGORY_IDS`) |
| F7 | Engine housing issue (`reconcile.ts`, `sharedHousing && categoryId === "rent"`) used by the frontend review screen | The frontend has no category parents, so Rent subcategories are not asked | When the frontend gains subcategories, pass parents to the engine (or use the skill's `housingQuestionApplies`/housing questions); add the `housingExpenses` onboarding answer |
| F8 | `src/components/finance/statement-queue.tsx` (`?? "USD"`) | Preview falls back to USD when an account has no currency | Require the account's currency (accounts always have one); no USD fallback |
| F9 | Approve screen totals | Shows the disposition-only "Other money sent/received" | Show `otherEntriesSentMinor`/`otherEntriesReceivedMinor` with the "also counted as expense" breakdown, personal-share adjustments and assigned-date markers, as the skill preview does |
| F10 | `docs/RELEASE_SCOPE.md` | Still lists "Money Owed improvements" and outstanding indicators | Owner to confirm the removal and update the scope document |

## Tests

`tests/generalisation.test.ts` (9 tests, synthetic, JPY and no housing):
- an empty new profile and workspace;
- housing questions only when they apply;
- whole-word merchant matching, with demo merchants isolated from personal workspaces;
- archived categories never proposed;
- user corrections override, and one-time corrections create no rule;
- editable default categories, and dynamic custom-category reporting;
- own-account masks;
- profile isolation.

Full suite: see PROJECT_STATUS.
