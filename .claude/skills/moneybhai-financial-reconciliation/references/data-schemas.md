# Data schemas

The authoritative definitions are the Zod schemas in
`src/lib/reconciliation/schemas.ts` (inputs) and the types in
`src/lib/reconciliation/types.ts` / `outputs.ts` (workspace and outputs).
Every command validates its input and prints each problem. Complete, working
examples: `fixtures/reconciliation-skill/scenario/`.

Conventions: amounts are **positive decimal strings** (`"1234.50"`) with the
direction given separately; dates `YYYY-MM-DD`; months `YYYY-MM`; IDs lower-case
`[a-z0-9_-]`. Every user decision carries `userStatement` — the user's words.

A transaction can be referenced by its ID (`t_…` / `m_…`, shown by `classify`
and `preview`) or by a selector `ref:<accountId>|<date>|<exact description>`,
with `|#2` for the second of identical rows. A selector must match exactly one
transaction.

## Inputs

### `onboarding.json` → `init`
```json
{
  "profile": { "id": "alex", "alias": "Alex", "country": "IN", "baseCurrency": "INR", "timezone": "Asia/Kolkata",
               "sharedHousing": true, "cashPolicy": "withdrawal_expense", "sharedExpenseQuestionThreshold": null,
               "housingExpenses": ["Rent", "Electricity"] },
  "accounts": [{ "id": "main-bank", "alias": "Main savings", "kind": "bank", "currency": "INR", "institution": "…",
                 "last4": "1234", "documentTypes": ["CSV statement"], "requiresStatements": true, "note": null }],
  "incomeSources": [{ "id": "salary", "name": "Salary", "kind": "salary", "keywords": ["EMPLOYER NAME"] }],
  "categories": [{ "op": "add", "id": "healthcare", "name": "Healthcare", "description": "…", "parentId": "miscellaneous", "userStatement": "…" }],
  "rules": [{ "text": "…user's words…", "userStatement": "…", "structured": null }],
  "userStatement": "…"
}
```
`kind`: bank, credit_card, debit_card, forex_card, wallet, savings, investment, loan, cash.
`cashPolicy`: `withdrawal_expense` | `cash_wallet`.

### Interpretation (PDF / text) → `extract --interpretation`
```json
{
  "by": "claude-code-session", "documentType": "travel card statement",
  "dateFormat": "DD MMM YYYY", "decimalSeparator": ".", "currency": "USD",
  "statementPeriod": { "start": "2026-09-01", "end": "2026-09-30", "evidence": { "page": 1, "line": 3, "text": "Statement period: 01 Sep 2026 to 30 Sep 2026" } },
  "statedTotals": { "openingBalance": { "amount": "0.00", "evidence": { "page": 1, "line": 4, "text": "Opening balance  0.00" } },
                    "closingBalance": null, "totalMoneyOut": null, "totalMoneyIn": null },
  "rows": [{ "page": 1, "line": 7, "dateText": "19 Sep 2026", "postingDateText": null, "dateKind": "transaction",
             "description": "HARBOURVIEW HOTEL", "amountText": "210.00 DR", "direction": "money_out",
             "directionEvidence": "DR suffix", "reference": null, "bankType": null }],
  "ignoredLines": [{ "page": 1, "line": 4, "reason": "Opening balance" }]
}
```
`dateFormat`: YYYY-MM-DD, DD/MM/YYYY, MM/DD/YYYY, DD.MM.YYYY, DD-MM-YYYY, MM-DD-YYYY, YYYY/MM/DD, DD MMM YYYY.

### `suggestions.json` → `suggest` (provisional)
```json
{ "by": "claude-code-session",
  "suggestions": [{ "txnId": "ref:main-bank|2026-09-26|DR MEHTA CLINIC", "type": "personal_expense", "categoryId": "healthcare",
                    "incomeSourceId": null, "reason": "A clinic payment is healthcare.", "confidence": "high" }] }
```
Shared expenses and reimbursements cannot be suggested — they need the user's facts.

### `answers.json` → `clarify`
```json
{ "answers": [{ "id": "mandatory:housing", "answer": "…user's words…", "finalPersonalHousing": "31600.00" },
              { "id": "mandatory:shared", "answer": "…" }],
  "add": [{ "id": "travel-card-inr", "question": "What did each travel-card purchase cost in INR?", "txnIds": [] }] }
```
Mandatory answers are accepted only after `sources-confirmed`, and an answer given before the latest source confirmation must be asked again.
Mandatory IDs: `mandatory:additional_sources`, `mandatory:housing` (needs `finalPersonalHousing`, `"0.00"` if none), `mandatory:shared`, `mandatory:reimbursements`, `mandatory:manual_items`, `mandatory:other`. Added questions become `interpreter:<id>` and must be answered.

### `decisions.json` → `decide` (all-or-nothing)
`{ "decisions": [ … ] }` — each has a `kind` and a `userStatement`:

| kind | Fields |
|---|---|
| `classify` | `txnId`, `classification {type, categoryId, incomeSourceId}`, `scope` this/month/permanent, `confirmPermanent`, `note` |
| `exclude` | `txnId`, `reason` |
| `housing_share` | `txnId`, `personalShare` |
| `personal_share` | `txnId`, `personalShare`, `reason` (default “Original expense adjusted to your final personal share”) — the user's exact final personal amount for one non-housing expense. Only it counts; the original stays as evidence. **No participant, receivable, payable or settlement** |
| `remove_personal_share` | `txnId` |
| `remove_housing_share` | `txnId` — the bill counts in full again and its housing question is asked again |
| `undo_resolution` | `txnId`, `resolution` duplicate/confirmed_date/not_shared/fx_amount — undo one earlier review decision |
| `edit_manual_entry` | `txnId`, optional `date` (same month), `description`, `amount`, `note` — same ID, so its decisions are kept; refused if an attached housing/personal amount would exceed the new amount |
| `report_movement` | `txnId`, `report` sent/received/null — reporting attribute: also list the transaction in Other Entries (e.g. an expense paid to a person). Never changes expenditure or income; counted once, under its disposition |
| `fx_amount` | `txnId`, `baseAmount` (what the user was charged in base currency), `note` |
| `duplicate` | `txnId` (the later one), `decision` keep/exclude |
| `confirm_date` | `txnId` (posting date accepted) |
| `not_shared` | `txnId` |
| `shared_expense` | `ref`, `txnId` (null if someone else paid), `date`, `description`, `categoryId`, `paidBy` ("you" or a name), `total` (when someone else paid), `split {method: equal/exact/percentage/weights/personal_share, others[], values[], personalShare}` |
| `reimbursement` | `txnId` (money received), `allocations [{expense: {ref}|{txnId}, participant, amount}]` — must equal the amount received |
| `settlement` | `expense`, `participant`, `settlement` collected/paid/waived, `amount`, `date`, `txnId`, `note` |
| `manual_entry` | `accountId`, `date`, `description`, `direction`, `amount`, `currency`, `classification`, `baseAmount`, `evidence`, `notDuplicateConfirmed`, `dateBasis` actual/assigned (`assigned` = an accounting date the user assigned because the payment date is unknown; shown everywhere as “assigned accounting date”, never as a verified transaction date) |
| `link_fee` | `txnId` (the fee), `purchaseTxnId` — the fee follows that purchase's category |
| `consolidate` | `txnIds` (2+, same month), `description`, `accountId`, `date`, `classification`, `confirmConsolidation: true` |
| `remove_consolidation` | `txnId` of the consolidated transaction |
| `update_policy` | any of `cashPolicy`, `sharedHousing`, `sharedExpenseQuestionThreshold`, `housingExpenses` (the user's list; `[]` = none) (open months recalculate; approved snapshots never change) |
| `remove_shared_expense` / `remove_manual_entry` / `clear_correction` | undo an earlier decision in an open month |
| `add_account` / `add_income_source` / `add_rule` / `archive_rule` / `category` | configuration changes (a new account reopens the month's source gate) |

`values` order is **you first**, then `others`. Percentages are strings with up to 2 decimals summing to 100.

## Workspace (`<workspace>/workspace.json`)

`{ schemaVersion: 1, skill, engine: ProfileState, accountMeta, categoryMeta, rulebook, documents[], months{}, decisions[], interpretations[], historicalWorkbooks[] }`
— `engine` is the existing MoneyBhai engine state (accounts, categories, rules,
transactions with provenance, corrections, resolutions, shared expenses,
settlements, approved closures with versions, audit). `documents` hold
fingerprints, periods, extraction method, counts and out-of-month rows — never
the original file. `months[M]` holds the source inventory, source gate,
clarifications, previews (hash), approvals, and — for a reopened month — the
draft revision's starting point (`revision`) and any cancelled revisions.
`kind: "historical_workbook"` marks months imported from the user's own
records. Do not edit it by hand.

Commands that change official state: `approve` (writes outputs), `reopen`
(starts a draft revision; the approved version stays official),
`cancel-revision` (discards it), `history --statement` (imports drafts, or
restores a MoneyBhai workbook's approved months), `export` (rebuilds outputs
from already approved months only).

## Outputs (`<workspace>/outputs/`, approved months only)

All share a header: `schemaVersion, kind, producedBy, generatedAt, profileId, currency, amountUnit: "integer minor units", minorUnitExponent, basis`.

| File | Content |
|---|---|
| `profile.json` | profile, accounts (with institution, document types), income sources, categories (definition, parent, merged into) |
| `rulebook.json` | precedence, category definitions, natural-language rules (with enforcement), engine rules, monthly adjustments, policies |
| `transactions.json` | every approved ledger entry: type, category, reporting category, original and base amounts, contributions (expense/income/investment/other received/other sent/rewards), informational Other Entries amounts (`reportedSentMinor`/`reportedReceivedMinor`), `personalShareMinor` + `adjustmentReason`, `dateSource` (transaction/posting/assigned), decision source and **layer**, reason, user-confirmed amounts, provenance (file, SHA-256, page/line or sheet/line, extraction method), version |
| `reconciliation.json` | per month: status, official version, revision in progress, cancelled revisions, closure versions, approvals (statement + preview hash), reopenings, source inventory, source gate, documents, clarifications, user decisions, interpretations, shared expenses, settlements, exclusions, validation; outstanding receivables/payables |
| `analytics.json` | per-month totals (with `revisionInProgress`), investment contributions/withdrawals, category totals, years, lifetime, category matrix, trend (cumulative savings), validation |
