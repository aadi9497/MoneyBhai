# Financial methodology

Implemented in `src/lib/finance/` (engine) and `src/lib/reconciliation/`
(workflow). Every rule here is enforced in code and covered by tests; you never
apply them by hand.

## Money

- Integer **minor units** per ISO 4217 currency (`src/lib/money.ts`). No floats.
- Inputs are decimal strings ("1234.50"); more decimals than the currency allows are rejected, never rounded.
- Amounts in different currencies are never combined. A non-base transaction counts only after the user gives the **base-currency settlement amount** (`fx_amount`). Exchange rates are never invented or looked up.

## Economic type is separate from category

The **type** decides whether and where a transaction counts; the **category**
decides which expense bucket. Every transaction contributes to at most one bucket.

| Type | Counts as |
|---|---|
| `personal_expense` | Expense = money out (or the confirmed housing personal share) |
| `shared_expense` | Expense = the user's share only; others' shares become receivables (or a payable when someone else paid) |
| `merchant_refund` | Negative expense in the original category, on the refund date |
| `income` | Income — only user-designated income sources match automatically |
| `reimbursement` | Other money received; settles receivables; never income; never reduces expenses again |
| `money_sent` / `money_received` / `loan_principal` | Other money sent / received (dispositions) |
| `cashback_reward` | Rewards (separate); does not reduce spending |
| `credit_card_repayment`, `internal_transfer`, `international_self_transfer` | Nothing — money moving between the user's own accounts |
| `investment` | Investments, tracked separately (contributions positive, withdrawals negative); not an expense |
| `loan_interest_fees` | Expense (default Miscellaneous) |
| `cash_withdrawal` | Withdrawal policy: Miscellaneous expense when withdrawn. Cash-wallet policy: transfer (cash purchases then count) |
| `excluded`, `informational` | Nothing (reason recorded) |
| `pending` | Nothing — blocks approval |

## Metrics

| Metric | Definition |
|---|---|
| Total income | Σ income contributions |
| Total personal expenditure | Σ expense contributions (refunds are negative) |
| Net savings | Income − personal expenditure (not a bank balance) |
| Savings rate | Net savings ÷ positive income × 100, 2 dp; undefined (—) when income ≤ 0 |
| Investments | Σ investment contributions − withdrawals |
| Receivables / payables | Shares owed − settlements − waivers |

## No double counting

- Shared expense paid by the user: expense = user share; reimbursements then settle the receivable and are not income.
- A **user-provided final personal share** (`personal_share` split) is used exactly — never divided again.
- Housing: the bill counts at the confirmed personal share. A flatmate's transfer of their half is `money_received`, not income and not a second reduction.
- Card repayments: the bank debit and the card credit are both `credit_card_repayment` (nothing counts); the purchases on the card statement are the expenses.
- Own-account transfers (recognised by last four digits, travel-card loads) count nothing on either side.
- Cash under the withdrawal policy is spent when withdrawn; purchases paid with that cash are **not** added again.
- Overlapping documents: identical rows (same account, dates, amount, merchant, reference) are imported once. Identical rows **inside one document** are kept as separate purchases, and flagged for the user to confirm when they look like duplicates.
- Same payment worded differently in two documents: asked as a cross-document duplicate question.

## Specific rules

| Situation | Rule |
|---|---|
| Housing applicability | Asked only when the user configured housing expenses, shares their home, or the month has a Rent (or Rent-subcategory) expense. A user with none is never asked for housing amounts. |
| Housing | Every housing bill (Rent and any Rent subcategory, e.g. utilities) needs the user's final personal amount **every month**, whether or not the home is shared. Nothing is carried over or assumed from earlier months. The month's confirmed total must equal the Rent total. |
| Personal amount (not housing) | `personal_share`: the user's exact final personal amount replaces the original amount in expenditure. The original transaction and amount are kept; no participant, receivable, payable or settlement is created. Use `shared_expense` only when the user wants money owed tracked. |
| Payment to a person that is also an expense | Disposition and reporting are separate: classify it by purpose (e.g. Miscellaneous expense) and `report_movement sent` lists it in Other Entries – Sent as well. Other Entries – Sent = money sent + these reports; expenditure counts it once. Own-account and NRE/NRO transfers are never reported as Sent. |
| Unknown payment dates | A manual entry with `dateBasis: assigned` uses an accounting date the user chose (e.g. month-end) and is marked as such in every output. |
| Merchant refund | Money back from a merchant for a purchase: negative expense in the purchase's category (from the user's history, then known merchants; otherwise asked). |
| Credit-balance refund | A card or account paying out its own credit balance (e.g. an overpaid card refunding to the bank): asked, normally recorded as a transfer between own accounts on both sides — never a merchant refund, never income. |
| Rewards and promotional credits | Cashback, rewards, points redemptions, statement and promotional credits: rewards bucket, spending unchanged. Only if the user says a credit refunds a specific purchase is it recorded as that merchant's refund. |
| Cash withdrawals | Configurable (`cashPolicy`, changeable with `update_policy`): spending when withdrawn, or a transfer to a cash wallet with cash purchases counted instead. Never both. |
| Own-account transfers | Recognised by the other account's last four digits: internal transfer; different currency or a forex card: international self-transfer. Both sides count nothing. Unknown "transfer to/from" accounts are asked. |
| Investments | Read from the account type, direction, description, ownership and the matching record. On the investment account's own statement money in is a contribution and money out a withdrawal; trades inside it (buy/sell units) count nothing; a transfer between two owned investment accounts counts nothing; dividends or interest credited inside it are asked (income, or stays invested). When the funding and the receiving account both report the same movement (opposite amount within 3 days, same reference or an investment account on one side), it is counted once — on the non-investment account — and the other record is its matching transfer. Unexplained money into or out of an investment account is asked. Money to the user's investment account or a plan is an investment contribution. **Money coming back** (redemptions, withdrawals, maturities, dividends, money from the investment account) is always asked: returned capital (investment withdrawal, not income) or investment income (income, with the user's income source). |
| Fees | Follow their underlying expense where identifiable: a fee naming exactly one purchase on the same account in the 3 days before it takes that purchase's category. A currency fee the tools cannot tie to a purchase is asked (`link_fee`); otherwise Miscellaneous. |
| Consolidation | Only on the user's explicit authorisation (`consolidate`, `confirmConsolidation: true`): one transaction for the combined base amount; the originals stay, excluded with "Consolidated into …" and full provenance. Reversible (`remove_consolidation`). |
| Corrections | One transaction (`this`), this merchant this month (`month`), or a permanent rule only on explicit instruction (`permanent` + `confirmPermanent`). |

## Dates and months

Calendar months by **transaction date**. Posting dates are kept. When only a
posting date exists, the user must confirm using it; each row records
`dateSource: "posting"` and stays flagged until confirmed. Rows dated outside
the target month are kept on the document record as evidence and not counted.

## Classification precedence

1. The user's correction for this transaction
2. The user's adjustment for this merchant in this month
3. (2b) The user's own classification from an imported historical workbook
4. The user's permanent rules (priority, then latest version)
5. Profile policies (repayments, own-account transfers, designated income, cash policy, fees, cashback, refunds; person-to-person payments and interest are sent to the user)
6. Merchant categories learned from approved months, then built-in merchant patterns
7. Interpreter (LLM) suggestion — provisional
8. Pending → the user is asked

When your suggestion disagrees with steps 5–6, or is low confidence, the
workflow raises a question; the user's answer becomes a correction (step 1).

## Approval and versions

`not_started → review_required ⇄ ready_for_approval → approved → reopened → approved (v2) …`

Approval snapshots every ledger entry and the totals. Approved months reject
edits and imports. **Reopening starts a draft revision**: the month's working
records become editable, but the latest approved version remains the official
record in the master ledger, dashboards, analytics, reports and every skill
output until the revised preview is explicitly approved (then it becomes the
next version; earlier versions stay in history). **Cancelling** the revision
restores the month's working records exactly as they were at reopening and
leaves the approved version untouched. Months never approved are not official.
Historical-workbook months are drafts until their preview is approved.
