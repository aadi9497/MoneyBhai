# Backend-first Phase 1 — Financial reconciliation skill

_Branch `claude/backend-first-reconciliation-skill` (from `2df235d`, Correction 1). Since frontend integration (2026-11-29) the five-tab app calls this same library directly; see [PROJECT_STATUS.md](PROJECT_STATUS.md)._

The owner restructured the sequence to build the backend first. Phase 1
delivers **`moneybhai-financial-reconciliation`**: a Claude Code project skill
that processes one person's monthly financial documents into approved,
consolidated records. It is tested inside Claude Code now, and is built so a
provider-independent web runtime can later call the same functions.

## How to invoke it

1. Open a Claude Code session on this repository (cloud or local) and run `npm ci` once.
2. Ask in plain language, for example: “Use the moneybhai-financial-reconciliation skill to reconcile September 2026”, or type `/moneybhai-financial-reconciliation`.
3. Give Claude your documents **in the session, not in the repository** (attach or upload them; on your own machine, give their paths). CSV, XLSX, text-based PDF and typed-in information are supported.
4. Answer the questions. Claude asks for onboarding details, missing sources, the six month-end questions and any transaction-specific questions, then shows the complete preview.
5. Approve only when the preview is right (“Yes, I approve the September preview as final.”). Outputs are written to `moneybhai-workspace/outputs/` (git-ignored), or to the `--workspace` folder you choose.

To try it with synthetic data, ask Claude to run the skill on
`fixtures/reconciliation-skill/documents/`, using the recorded answers in
`fixtures/reconciliation-skill/scenario/`. To run the deterministic part directly:

```bash
npm run -s skill -- help
```

## What was built

| Part | Path |
|---|---|
| Skill instructions | `.claude/skills/moneybhai-financial-reconciliation/SKILL.md` |
| Methodology, document intelligence, categories and rules, schemas, workbook contract, edge cases | `.claude/skills/moneybhai-financial-reconciliation/references/` |
| Reusable workflow functions (pure, provider-independent) | `src/lib/reconciliation/` — workspace, extraction, decisions, review (gates, questions, preview), approval, outputs, workbook, history |
| Local text-PDF and plain-text line extraction | `src/lib/files/pdf.ts` (pdfjs-dist, no OCR, no upload) |
| CLI runtime used by the skill | `scripts/moneybhai-skill.ts` (`npm run skill`) |
| Synthetic documents and recorded scenario | `fixtures/reconciliation-skill/` (`npm run skill:fixtures`) |
| Tests | `tests/reconciliation-skill.test.ts`, `tests/skill-helpers.ts` |

**Reused unchanged:** money arithmetic, date parsing, column analysis and
mapping (Correction 1), classification precedence, reconciliation,
deduplication, shared expenses and settlements, approval/reopen with versions,
historical workbook mapping, analytics, XLSX decoding.

**Engine changes (backward compatible, optional fields only):** transaction
origin `pdf`/`text`; `sourceRef` and `extractionMethod` provenance on rows;
`ProfileState.suggestions` applied at precedence 6 (interpreter suggestion,
previously unimplemented); `Profile.isDemo` widened to `boolean`.

**New dependencies (dev):** `tsx` (runs the TypeScript CLI) and `pdfjs-dist`
(local PDF text extraction).

## The four layers

| Layer | Recorded as |
|---|---|
| LLM interpretation (provisional) | `interpretations[]`; rows with `extractionMethod: llm_interpreted_evidence_validated`; suggestions with `decisionSource: ai_suggestion`, layer `llm_interpretation_provisional` |
| User-approved decisions | `decisions[]`, each with the user's verbatim `userStatement`; corrections, rules, shares, FX amounts, inventory statements, clarifications |
| Deterministic calculations | `src/lib/finance` + `src/lib/reconciliation` — integer minor units, validation checks in every preview and output |
| Official approved outputs | approved closures (immutable, versioned) → `profile.json`, `rulebook.json`, `transactions.json`, `reconciliation.json`, `analytics.json`, consolidated XLSX |

## Gates (enforced in code, not only in the instructions)

- **Source collection:** every account must be `complete`, `no_activity` (the user's words) or `not_required`, and the user must confirm that nothing else is outstanding. Row dates never prove coverage; a printed period (verified against the file) or the user's confirmation does.
- **Clarification:** the six mandatory questions answered verbatim (housing with a confirmed final amount), interpreter questions answered, and every generated question resolved by a decision — classification, housing share, FX amount, duplicates, posting dates, low-confidence or conflicting interpretations, cross-document duplicates.
- **Approval:** the preview must have been shown (hash recorded), the state must still produce that hash, every validation check must pass, and the statement must be an explicit, unconditional approval. Hesitant or conditional wording is refused.

## Test results

Checkpoint run (2026-11-28, after the corrections above): lint ✅ · typecheck ✅ · unit **154/154** ✅ (33 skill, 9 revision, 16 rule-parity, plus the existing suites) · build ✅ · Playwright **18/18** ✅ desktop and mobile. A CLI rehearsal covered the following, all as specified:
- historical drafts approved one month at a time;
- `export` refused before any approval;
- mandatory answers refused before source confirmation;
- September approved v1 with the same totals as before;
- reopen, with `status` and `export` still reporting v1;
- cancel-revision, after which v1 was unchanged.

### Initial run (Phase 1 delivery)

| Check | Result |
|---|---|
| `npm run lint` | ✅ clean |
| `npm run typecheck` | ✅ clean |
| `npm test` | ✅ **129/129** (96 existing + 33 new skill tests) — 154/154 at the checkpoint |
| `npm run build` | ✅ |
| `npm run test:e2e` | ✅ **18/18** desktop and mobile Chromium (frontend unaffected) |
| `npm run skill:fixtures` twice | ✅ deterministic (second run: all files unchanged) |

End-to-end CLI run on the synthetic documents (fresh workspace, recorded answers):

| Step | Result |
|---|---|
| Historical tracker (generic XLSX) | 14 rows; Jul and Aug 2026 approved after the user confirmed the mapping |
| Bank CSV (metadata lines, DD/MM/YYYY, Withdrawal/Deposit, balance) | 15 rows, balance check passed, coverage proven from the printed period |
| Overlapping bank download (15–30 Sep) | 9 rows recognised as already imported; 0 added |
| Card XLSX (Excel dates, unsigned + Dr/Cr, formula total) | 13 rows; 12 in September; 1 August row kept as evidence |
| Travel-card PDF (USD, DD MMM YYYY, DR/CR) | 5 interpreted rows validated against their lines; stated debits, credits and balances reconcile |
| Approval attempted before the gates | refused |
| September preview after answers and decisions | ready; 13/13 validation checks pass |
| Approval | v1; outputs written; workbook re-opened and validated 19/19; model validation 20/20 |

September totals (INR), identical to the hand-computed `fixtures/reconciliation-skill/expected.json`:
income **185,412.50** · personal expenditure **94,704.75** · net savings **90,707.75** · savings rate **48.92%** · investments **15,000.00** ·
Food 6,710.00 · Transport 3,422.00 · Shopping 23,213.00 · Household 3,630.75 · Rent 31,600.00 · Miscellaneous 26,129.00 (incl. Healthcare 2,680.00) ·
other received 31,400.00 · rewards 250.00 · owed to the user 1,400.00 · owed by the user 300.00.
Lifetime (Jul–Sep): income 555,412.50 · expenditure 167,145.40 · net savings 388,267.10.

The tests also cover: fabricated, omitted or misdirected PDF rows and unreconciled totals (rejected); ambiguous dates and unproven signs (blocked until confirmed); missing statements (blocking); unverifiable period evidence (rejected); one-time vs permanent corrections; category add/rename/redefine/merge/archive and subcategory roll-up; manual-entry duplicate guard; cross-document duplicates; stale or unseen previews; reopen → version 2 with version 1 kept; exact restore from the skill's own workbook (and refusal of an edited one).

**Not yet verified:** a live session where Claude interprets real, previously unseen documents and talks to a real user. The interpretation, suggestion and answer files in the tests are recorded. That manual validation is the next step agreed with the owner.

## Checkpoint corrections (before live acceptance testing)

**1. Reopening is a draft revision.** `reopen` starts an editable draft of an approved month. Its latest approved version stays authoritative in the master ledger, the dashboards' month figures, Master Data, the Excel/PDF report model and every skill output. The preview shows the official version next to the draft. Only an explicitly approved revised preview creates the next version. `cancel-revision` restores the month's working records exactly as they were at reopening (transactions, corrections, suggestions, shares, FX amounts, duplicate and date decisions, coverage, month questions, splits, settlements, documents and the session) and leaves the approved version unchanged. Engine: `reopenMonth` captures `closure.revision`, `cancelRevision` restores it, `approveMonth` clears it, and `masterLedger`/`monthFigures` report reopened months from their latest approved version. In the app, the Overview, downloads and All Transactions show the approved version while a revision is open; Monthly Reconciliation shows the draft beside it.

**2. Financial rule parity** (all deterministic; nothing about any person is hardcoded — checked by a test):

| Rule | Implementation |
|---|---|
| Housing: every bill, every month, never assumed | Question for every Rent/Rent-subcategory bill without a confirmed personal amount (shared home or not); mandatory monthly total cross-checked against Rent; nothing carried between months |
| Mandatory questions after source collection | Refused before `sources-confirmed`; a later document or new account reopens the source gate, and answers given before the latest confirmation must be asked again |
| Merchant vs credit-balance refunds | Merchant refunds are negative expense in the purchase category (history, then known merchants). Credit-balance refunds are asked (normally a transfer), never a merchant refund or income |
| Rewards and promotional credits | Cashback, rewards, points, statement and promotional credits are tracked as rewards; spending is unchanged unless the user says a credit refunds a specific purchase |
| Cash withdrawals | `cashPolicy` at onboarding; `update_policy` to change it |
| Own-account and overseas transfers | Detected by last four digits: an internal transfer, or an international self-transfer when the currency differs or it's a forex card; unknown accounts are asked |
| Returned investment funds | Redemptions, withdrawals, maturities, dividends and money from the user's investment account are always asked: returned capital or income. Money to the investment account is an investment contribution |
| Fees | A fee naming exactly one recent purchase follows its category; a currency fee that can't be tied to a purchase is asked (`link_fee`) |
| Consolidation | `consolidate` only with `confirmConsolidation: true`; originals kept, excluded with provenance; reversible |
| One-time vs permanent rules | `this` / `month` / `permanent` (+ `confirmPermanent`); natural-language rules are deterministic or guidance |
| Complete itemised preview | Every transaction appears (counted, neutral, excluded or unresolved — checked). New Adjustments section shows each confirmed amount, split, duplicate decision, consolidation, fee link and correction with its original value. Approval is blocked while anything is unresolved |

**3. Workbook** verified by tests that re-read the file: sheets are exactly Overview, Master Data, Income, Other Entries, Rulebook and one sheet per approved month, in order. Overview holds the key figures, the monthly summary/trend, the category matrix and validation. There are no Money Owed, Bills & Obligations, Summary or Category Matrix sheets. **Pending:** reproducing the user's original workbook format, and Excel charts. No library migration was made.

**4. Live acceptance preparation**
- Historical (e.g. preceding-month) workbooks in the user's own layout are imported as **drafts**. `history` lists every sheet (transaction table or summary) with its headers and lets you choose sheets. Each imported month needs its preview shown and explicit approval. Restoring a workbook this skill produced remains exact.
- **Reporting attributes (live-test fix):** `personal_share` (exact personal amount for any personal expense, no counterparty or money owed), `report_movement` (an expense paid to a person also listed in Other Entries – Sent/Received, counted once), `dateBasis: assigned` for manual entries, and specific exclusion/correction reasons (the user's words) in the ledger, preview, JSON and workbook. Tests: `tests/reporting-attributes.test.ts`.
- **Formula rows (live-test fix):** only rows with an aggregating formula (SUM/SUMIF/SUBTOTAL…, ranges, links to other sheets, several cells of the same column) or a Total/Balance label are summaries. Serial-number formulas (`=A14+1`) and per-row computed amounts no longer make every row a “total”. Amounts that are not whole minor units (`=120.25/2` → 60.125, float artefacts) are listed by `history` and refused with sheet, Excel row and formula; the user's exact amount goes in the mapping's `confirmedAmounts` (within one minor unit; recorded in provenance). Tests: `tests/workbook-formulas.test.ts`.
- `SKILL.md` has a live-session protocol. Never answer any question for the user. Never reuse fixture answers or `expected.json`. No outputs before explicit approval: `export` only rebuilds from already-approved months, and refuses when there are none.
- `moneybhai-documents/` is a git-ignored place for uploaded documents. A hygiene test ensures workspaces and documents are never tracked.

## Live acceptance test — readiness checklist

1. New Claude Code session on `claude/backend-first-reconciliation-skill`; `npm ci`.
2. Put the anonymised documents and the preceding-month workbook in `moneybhai-documents/` (git-ignored) or give their paths outside the repository.
3. Ask Claude to use the `moneybhai-financial-reconciliation` skill with a fresh workspace (for example `--workspace moneybhai-workspaces/live-1`).
4. Expect, in order: onboarding questions → workbook inspection and mapping confirmation → preview and approval of the preceding month (only if you approve it) → statements one by one, with any format questions → source confirmation → the six mandatory questions plus transaction-specific ones → the complete preview → your explicit approval → outputs.
5. Judge the results against your documents and your own figures. The synthetic `expected.json` is not used.

## Limitations

- Text-based PDFs only — no OCR for scanned statements or images.
- Pending: the user's original workbook layout is not reproduced (a standard workbook is produced; the original is untouched), and the workbook has no embedded charts.
- Eight date formats; 2-digit years are not supported.
- Generic historical workbooks need a confirmed column/label mapping; the original file is never edited (a new consolidated workbook is produced).
- Restoring needs the profile to have the workbook's account IDs (or a confirmed account map).
- One workspace per person; there is no multi-user runtime or storage yet. The app keeps one workspace per local profile in the browser.
- `npm audit` still reports the existing moderate `uuid` advisory via `exceljs`.

## Not in this phase

No frontend changes, no runtime AI integration, no paid or external API, no
backend service. Next phases (after manual validation of the skill) are to be
agreed with the owner.
