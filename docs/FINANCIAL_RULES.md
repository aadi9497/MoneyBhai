# Financial rulebook

How MoneyBhai turns statement lines into official figures. Implemented in
`src/lib/finance/`; every rule below is covered by tests in `tests/`.

## Core model

- **Signed source amounts.** Negative means money left the account; positive means money came in.
- **Transaction type and category are separate fields.** A type decides *whether* a transaction counts; a category decides *where*.
- **Contributions.** Each transaction contributes to at most one of: expense (by category), income, investment, other money received or sent, or rewards. Transfers contribute nothing. A transaction therefore never counts twice.
- **Calendar months by transaction date.** Posting dates and statement cycles are ignored. A row with only a posting date is flagged as `date` uncertainty.
- **Base currency only.** A non-base transaction contributes nothing until the user confirms the base amount (`fx_rate` issue). Rates are never invented.

## Contribution by type

| Type | Contribution |
|---|---|
| Personal expense | Expense = money out (or the confirmed housing personal share) |
| Shared expense | Expense = the user's approved share only; other shares become receivables |
| Merchant refund | Negative expense in the original category, dated on the refund date |
| Income | Income (only user-designated income sources match automatically) |
| Reimbursement | Other money received; settles a receivable; never income; never reduces expenses again |
| Money sent / received, loan principal | Other money sent / received |
| Cashback / reward | Rewards (separate); spending is not reduced unless the user approves that policy |
| Card repayment, internal transfer, international self-transfer | Nothing (a transfer) |
| Investment | Investment contribution (separate; not subtracted from net savings again) |
| Loan interest & fees | Expense (default Miscellaneous) |
| Cash withdrawal | Withdrawal-based policy: Miscellaneous expense. Cash-wallet policy: transfer |
| Excluded, informational | Nothing |
| Pending | Nothing — blocks approval |

## Classification precedence (spec §11)

1. **Correction** for this transaction.
2. **Monthly adjustment** for this merchant in this month.
3. **Permanent user rule.** Matches the merchant and direction; highest priority wins, then the latest version. Applies from its `effectiveFrom` month.
4. **Profile policy.** Card repayments; own-account transfers detected by last four digits (to the user's investment account: an investment contribution); travel-card top-ups; investments; designated income sources; money returned from investments (sent to review: returned capital or income?); credit-balance refunds (sent to review, usually a transfer); the cash policy; fees (a fee naming exactly one purchase on the same account within the previous 3 days follows that purchase's category, otherwise Miscellaneous); cashback, rewards and promotional/statement credits; merchant refunds (category from approved history, then known merchants); person-to-person payments and interest (sent to review).
5. **Learned or known merchant.** Merchant → category learned from approved months first, then the built-in keyword table (`MERCHANT_KEYWORDS`).
6. **AI suggestion.** Not configured.
7. **Pending clarification.**

**Correction scopes:** this transaction, all of this merchant this month, or
a permanent rule. A one-time correction never creates a rule.

## Metric definitions

| Metric | Definition |
|---|---|
| Total Income | Σ income contributions |
| Total Expenses | Σ expense contributions, including negative refunds |
| Net Savings | Income − Expenses (not a bank balance) |
| Savings Rate | Net Savings ÷ Income × 100, rounded to 2 dp; shown as "—" when income ≤ 0 |
| Investments | Σ investment contributions |
| Outstanding receivables / payables | Σ shares owed − settlements − waivers (live; independent of month closure) |

## Review issues (all material, all block approval)

`classify`, `category`, `shared_details`, `shared_suggestion` (Food/Household
purchases at or above the profile threshold), `housing_share` (shared housing:
rent-category bills need this month's personal share), `fx_rate`,
`duplicate`, `date`, `coverage` (an account requiring statements has no data
and no "no activity" confirmation), and `question` (the four month-end
questions).

## Shared expenses

- Splits: equal, exact or percentage, computed with largest-remainder allocation so shares **always sum exactly** to the total.
- **The user paid:** their share is the expense; each participant's share is a receivable.
- **Someone else paid:** their payment is recorded as a manual entry, of which only the user's share counts as expense; the share is also a payable.
- Settlements can be collected, paid or waived. Overpayment is refused. Waivers are recorded separately and never counted as collected.
- Reimbursements must allocate the full amount received to outstanding receivables.

## Deduplication

- **Same file** (same SHA-256 fingerprint for the account): rejected as already imported.
- **Same row from another file:** a content-derived ID (account, dates, amount, currency, merchant, reference, occurrence) means it is skipped.
- **Identical rows within one file:** the occurrence suffix keeps both.
- **Possible duplicates:** same account, merchant and amount within 3 days, without distinct references, are flagged for the user to keep or exclude.

## Monthly approval

`not_started → review_required ⇄ ready_for_approval → approved → reopened → …`

- Approval snapshots every ledger entry and the totals as a new version.
- **Reopening starts a draft revision.** The month's working records become editable, but its latest approved version stays the official record in the master ledger, dashboards (`monthFigures`), Master Data and reports until the revision is approved (`approveMonth` → next version). `cancelRevision` restores the month's working records exactly as they were at reopening (captured in `closure.revision`) and leaves the approved version unchanged. The Overview and Approve screens show the draft for a reopened month (frontend unchanged in this phase).
- Approved months reject edits and imports; rows for them are skipped and reported.
- Settlements may change after closure; approved expenses never do.
- "Importing" and "Processing" are transient UI states in Phase 1, not stored.
