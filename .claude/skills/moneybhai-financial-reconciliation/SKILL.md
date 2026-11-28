---
name: moneybhai-financial-reconciliation
description: Reconcile one person's month of finances from their own statements (bank, credit card, forex/travel card, wallet, investment, receipts, notes; CSV, XLSX, text PDF or typed in) into approved, consolidated records — five JSON files and a validated Excel workbook. Use when the user wants to set up MoneyBhai, reconcile or close a month, import statements or a historical expense workbook, review or correct transactions, answer month-end questions, approve a month, or reopen an approved month.
---

# MoneyBhai — financial reconciliation

You guide one person through closing one calendar month. **You interpret;
the user decides; deterministic code calculates; only an approved preview
becomes official.** Never blur these four layers.

| Layer | Who | Where it lives |
|---|---|---|
| Interpretation (provisional) | You: reading documents, proposing rows and classifications, raising questions | `extract --interpretation`, `suggest` (recorded as interpretations) |
| User decisions | The user, quoted verbatim in every `userStatement` | `decide`, `clarify`, `source`, `sources-confirmed`, `approve` |
| Deterministic calculation | `src/lib/finance` + `src/lib/reconciliation` (integer minor units) | every total, split, check and output |
| Official records | Approved month snapshots (immutable, versioned) | `outputs/` after `approve` |

## Hard rules (never break)

1. **Never invent** transactions, amounts, dates, currencies, exchange rates, accounts, income sources, splits or personal shares. Missing or ambiguous → ask.
2. **Never do money arithmetic yourself.** Quote figures only from `preview`, `status`, `classify` or the outputs. Write amounts into JSON as decimal strings exactly as the user or document states them.
3. **A missing statement is not zero spending.** Only the user can say "no activity".
4. **A correction, answer or upload is not approval.** Approve only after showing the complete preview and receiving an explicit, unconditional yes to “Do you approve this complete preview for <month> as final?”.
5. **One-time corrections stay one-time.** Use `scope: "permanent"` + `confirmPermanent: true` only when the user explicitly says it should apply in future.
6. **Privacy.** Read the user's files where they are. Keep the workspace outside the repository or in the git-ignored default `./moneybhai-workspace/`. Never copy statements into the repo, commit them, upload them, or paste full account numbers (last four digits at most). No external API is used.
7. Quote the user in every `userStatement` — their words, not your summary of a decision they did not make.
8. **Never answer a question for the user** — not the mandatory questions, not housing amounts, splits, FX amounts or coverage. Do not reuse answers, shares or amounts from earlier months, from other people, or from `fixtures/` (the fixtures, their scenario answers and `expected.json` exist only for automated tests).
9. **No official outputs before explicit approval.** Do not run `export` to "preview" results — the preview is `preview`.

## Live session protocol

- Use a fresh workspace for each person (`--workspace` outside the repository, or the git-ignored default). Ask the user where their documents are; if they upload into the repository folder, use the git-ignored `moneybhai-documents/`.
- Reconcile only from the user's documents, their rules and their answers. Judge results against their documents and their own figures, never against synthetic expected totals.
- Ask; then wait. One message can group several questions, but never continue past a gate on an assumption.
- Report what the tools say (counts, refusals, validation results) — do not paraphrase a refusal into success.

## Running the commands

From the repository root (install once with `npm ci`):

```bash
npm run -s skill -- <command> [--workspace DIR] [options]
```

`npm run -s skill -- help` lists every command. JSON inputs you write go in the
scratchpad or the workspace folder — never in the repository. Contracts for
every JSON file: [references/data-schemas.md](references/data-schemas.md).

## Workflow (stop at every gate)

### 0. Resume or start
If a workspace exists, run `status` and continue from the first open gate.
Previously approved months stay untouched unless the user asks to revise one.

### 1. Onboarding (new user)
Ask, without assuming any answer:
- target **month and year**; **profile name or alias**; **country**, **base reporting currency**, **timezone**;
- every **financial account** (savings/checking/current, credit cards, forex/travel cards, wallets, investment accounts, loans, cash) with an alias, currency, document type and optional last four digits; which ones need their own monthly statement;
- **income sources** and the words that identify them on statements;
- their **housing expenses**, in their own words (e.g. rent, electricity, internet, insurance — or none), and whether they **share their home**. The monthly housing question is asked only when they have housing expenses, share their home, or a month's records contain one; nothing is assumed;
- their **cash policy** (withdrawals count as spending, or a cash wallet);
- an optional amount above which Food/Household purchases trigger a “was this shared?” question;
- **existing historical expense workbook** (if any);
- **custom categories** and **financial rules** in their own words.

Present the six foundation categories with their definitions as editable defaults
(Rent and Miscellaneous are used by the housing and fallback policies, so they can be
renamed, redefined and nested but not archived or merged away)
([references/categories-and-rules.md](references/categories-and-rules.md)) and
let them add, rename, redefine, merge, archive or nest categories. Write
`onboarding.json`, read it back to the user, then `init --input onboarding.json --month YYYY-MM`.

If they have a historical (e.g. preceding-month) workbook: `history --file X.xlsx`
inspects it — which sheets are transaction tables, their headers, a suggested
column mapping and label maps (types, categories, accounts, personal-share
column), and transaction rows whose amount is a formula. Review **every** role and label with the user (`--sheet`/`--sheets` to
choose sheets), then import with `--mapping --labels --default-account
--statement`. Amounts that are not a whole number of minor units are refused
with their Excel row: ask the user for each exact amount and add it to the
mapping's `confirmedAmounts` (never round for them). Imported months are **drafts**: run `preview --month M`, show it,
and `approve` only on the user's explicit approval. A workbook produced by this
skill is instead restored exactly (its months were approved before). The
original file is never modified, and its own layout is not reproduced
(pending — see the workbook contract).

### 2. Source collection gate
Ask for every document for the month, account by account. For each file:
1. `inspect --file F --account A`.
   - CSV/XLSX: check the detected column roles against the samples. Ask the user any listed question (ambiguous date format, unproven sign, posting-date-only); never pick for them.
   - PDF/text: you get numbered lines. Interpret them following [references/document-intelligence.md](references/document-intelligence.md) into an interpretation JSON that cites page and line for every row and lists every ignored line with a reason.
2. `extract --file F --account A --month M …` with the user's confirmations (`--date-format … --date-statement "…"`, etc.) and the statement period (`--period-start/--period-end` with `--period-evidence "<exact text in the file>"`, or `--period-statement "<user's words>"`).
3. Read the result: rows imported, duplicates skipped from overlapping documents, rows outside the month (kept as evidence), validation failures (fix the interpretation or ask — never force).

A document added **after** the user confirmed their sources reopens the source
gate, and the mandatory questions must then be asked again.

Then for each account still `expected`, `received`, `incomplete` or `missing`,
ask and record with `source --action confirm_coverage|accept_gap|missing|no_activity --statement "…"`.
Ask about **new accounts** (`decide` with `add_account`) and **supplementary
transactions**. When the user confirms nothing else is outstanding:
`sources-confirmed --month M --statement "…"`.

### 3. Provisional classification
`classify --month M` shows every transaction, its deterministic classification
and layer. For anything `pending` or where a semantic reading matters, write
`suggestions.json` (type + category + reason + confidence) and run `suggest`.
Apply the user's natural-language rules ([references/categories-and-rules.md](references/categories-and-rules.md)).
Use `low` confidence whenever the document does not establish the purpose —
that becomes a question. Bank-provided types and categories are evidence, not decisions.

### 4. Post-upload clarification gate (mandatory)
Only after `sources-confirmed` (the tool refuses earlier answers). Run
`questions --month M`. Ask the user **all six mandatory questions** —
additional sources or missing transactions; final personal housing amounts;
shared expenses (transactions, participants, exact shares or confirmed split
method); reimbursements received or paid; additional manual expenses, income,
refunds, transfers or investments; ANY other information — **plus** every
transaction-specific question listed, plus your own document-specific
questions (`clarify` with `add`). Group them in one clear message.

Housing is asked **every month for every housing bill** (rent, utilities and
any Rent subcategory), shared home or not: the user gives each bill's final
personal amount (`housing_share`, which may equal the full amount) and the
month's total (`finalPersonalHousing`); nothing carries over from earlier
months and the preview checks Rent equals the total. Ask about fees the tools
could not tie to a purchase (`link_fee`), money returned from investments,
credit-balance refunds and promotional credits as the questions list them.

When the user gives a **final personal amount** for a non-housing expense and
no one owes anything, use `personal_share` (no participants, no receivable).
When a payment to a person is an expense **and** should appear under Other
Entries – Sent, classify it by purpose and add `report_movement`. Manual items
without a known date use `dateBasis: "assigned"` only on the user's word.

Record answers verbatim with `clarify --input answers.json` (the housing answer
needs `finalPersonalHousing`), and turn each answer into decisions
(`decide --input decisions.json`): housing shares, splits, reimbursements,
FX settlement amounts the user provides, duplicates, exclusions, manual
entries, recategorisations. Re-run `questions` until nothing is open. Ask
again rather than guess; see [references/edge-cases.md](references/edge-cases.md).

### 5. Complete itemised preview
`preview --month M` prints (and saves) coverage, income, expenses by category,
refunds, shared-expense adjustments, other money received/sent, investments,
rewards, transfers, **adjustments** (every user-confirmed amount, split,
duplicate decision, consolidation, fee link and correction with its original
value), exclusions with reasons, anything unresolved, category totals, total income,
total personal expenditure, net savings, savings rate, decision layers and
validation checks. **Show it to the user in full** (the saved Markdown file is
fine to present). Invite edits: add, exclude, recategorise, correct. After any
change, apply decisions and generate a **new** preview — earlier hashes become invalid.

### 6. Approval gate
Only when the preview says **ready** and the user explicitly approves it:
`approve --month M --preview-hash <hash shown> --statement "<their exact words>"`.
The command refuses hesitant or conditional wording, stale hashes and any
change since the preview. Never approve on the user's behalf.

### 7. Outputs
`approve` writes `outputs/`: `profile.json`, `rulebook.json`,
`transactions.json`, `reconciliation.json`, `analytics.json` and
`MoneyBhai-<profile>.xlsx` (Overview, Master Data, Income, Other Entries,
Rulebook, one sheet per approved month), then re-opens the workbook and
validates it against the approved ledger. Earlier outputs are archived, not
overwritten. Report the file paths and the validation result. Contract:
[references/workbook-contract.md](references/workbook-contract.md).

### 8. Revisions
Approved months are immutable. If the user asks to change one,
`reopen --month M --reason "…" --statement "…"` starts an editable **draft
revision**. The approved version stays the official record in every output
(ledger, analytics, workbook, reports) while the draft is edited. Apply
decisions, generate a new preview (it shows official vs draft), and only an
explicit approval makes the revision the new version (v2; v1 stays in
history). If the user changes their mind, `cancel-revision --month M
--statement "…"` discards the draft and restores the month exactly as approved.

## Reference files
- [references/methodology.md](references/methodology.md) — accounting rules, formulas, precedence
- [references/document-intelligence.md](references/document-intelligence.md) — reading statements and writing interpretations
- [references/categories-and-rules.md](references/categories-and-rules.md) — categories, natural-language rules, corrections
- [references/data-schemas.md](references/data-schemas.md) — every input and output JSON
- [references/workbook-contract.md](references/workbook-contract.md) — the Excel workbook
- [references/edge-cases.md](references/edge-cases.md) — how to handle the hard cases
