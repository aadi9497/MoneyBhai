# Backend-first Phase 1 — Financial reconciliation skill

_Branch `claude/backend-first-reconciliation-skill` (from `2df235d`, Correction 1). Frontend unchanged._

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

## Actual initial test results (2026-11-28, this branch)

| Check | Result |
|---|---|
| `npm run lint` | ✅ clean |
| `npm run typecheck` | ✅ clean |
| `npm test` | ✅ **129/129** (96 existing + 33 new skill tests) |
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

## Limitations

- Text-based PDFs only — no OCR for scanned statements or images.
- Eight date formats; 2-digit years are not supported.
- The workbook has tables, not embedded charts (ExcelJS cannot write charts).
- Generic historical workbooks need a confirmed column/label mapping; the original file is never edited (a new consolidated workbook is produced).
- Restoring needs the profile to have the workbook's account IDs (or a confirmed account map).
- One workspace per person; there is no multi-user runtime or storage yet. The frontend does not read the skill's outputs yet.
- `npm audit` still reports the existing moderate `uuid` advisory via `exceljs`.

## Not in this phase

No frontend changes, no runtime AI integration, no paid or external API, no
backend service. Next phases (after manual validation of the skill) are to be
agreed with the owner.
