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
- whether they **share their home** (housing then needs a confirmed personal share every month) and their **cash policy** (withdrawals count as spending, or a cash wallet);
- an optional amount above which Food/Household purchases trigger a “was this shared?” question;
- **existing historical expense workbook** (if any);
- **custom categories** and **financial rules** in their own words.

Present the six foundation categories with their definitions
([references/categories-and-rules.md](references/categories-and-rules.md)) and
let them add, rename, redefine, merge, archive or nest categories. Write
`onboarding.json`, read it back to the user, then `init --input onboarding.json --month YYYY-MM`.

If they have a historical workbook: `history --file X.xlsx` (inspect), confirm
the suggested mapping and labels with them, then import with `--statement`. A
MoneyBhai workbook is restored exactly. The original file is never modified.

### 2. Source collection gate
Ask for every document for the month, account by account. For each file:
1. `inspect --file F --account A`.
   - CSV/XLSX: check the detected column roles against the samples. Ask the user any listed question (ambiguous date format, unproven sign, posting-date-only); never pick for them.
   - PDF/text: you get numbered lines. Interpret them following [references/document-intelligence.md](references/document-intelligence.md) into an interpretation JSON that cites page and line for every row and lists every ignored line with a reason.
2. `extract --file F --account A --month M …` with the user's confirmations (`--date-format … --date-statement "…"`, etc.) and the statement period (`--period-start/--period-end` with `--period-evidence "<exact text in the file>"`, or `--period-statement "<user's words>"`).
3. Read the result: rows imported, duplicates skipped from overlapping documents, rows outside the month (kept as evidence), validation failures (fix the interpretation or ask — never force).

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
Run `questions --month M`. Ask the user **all six mandatory questions** —
additional sources or missing transactions; final personal housing amounts;
shared expenses (transactions, participants, exact shares or confirmed split
method); reimbursements received or paid; additional manual expenses, income,
refunds, transfers or investments; ANY other information — **plus** every
transaction-specific question listed, plus your own document-specific
questions (`clarify` with `add`). Group them in one clear message.

Record answers verbatim with `clarify --input answers.json` (the housing answer
needs `finalPersonalHousing`), and turn each answer into decisions
(`decide --input decisions.json`): housing shares, splits, reimbursements,
FX settlement amounts the user provides, duplicates, exclusions, manual
entries, recategorisations. Re-run `questions` until nothing is open. Ask
again rather than guess; see [references/edge-cases.md](references/edge-cases.md).

### 5. Complete itemised preview
`preview --month M` prints (and saves) coverage, income, expenses by category,
refunds, shared-expense adjustments, other money received/sent, investments,
rewards, transfers, exclusions with reasons, category totals, total income,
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
Approved months are immutable. If the user asks to change one:
`reopen --month M --reason "…" --statement "…"`, apply decisions, new preview,
new explicit approval → version 2. Version 1 stays in history.

## Reference files
- [references/methodology.md](references/methodology.md) — accounting rules, formulas, precedence
- [references/document-intelligence.md](references/document-intelligence.md) — reading statements and writing interpretations
- [references/categories-and-rules.md](references/categories-and-rules.md) — categories, natural-language rules, corrections
- [references/data-schemas.md](references/data-schemas.md) — every input and output JSON
- [references/workbook-contract.md](references/workbook-contract.md) — the Excel workbook
- [references/edge-cases.md](references/edge-cases.md) — how to handle the hard cases
