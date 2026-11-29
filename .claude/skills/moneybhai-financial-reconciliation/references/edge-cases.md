# Edge cases

| Situation | What to do |
|---|---|
| Statement not supplied | Status stays `expected`/`missing`; approval is blocked. Ask. Never assume zero. |
| Account had no activity | Only on the user's explicit word: `source --action no_activity`. |
| Statement period not printed | Ask whether the file covers the whole month (`confirm_coverage`) or which days are missing. |
| Two statements overlap | Extract both; identical rows are imported once (reported as skipped duplicates). |
| Same payment, different wording in two documents | A cross-document duplicate question appears; the user decides (`duplicate` exclude on the later one). |
| Two genuine identical purchases | Kept; if flagged as possible duplicates, ask and record `duplicate keep`. |
| Row dated in another month | Kept as evidence on the document, not counted. Mention it. |
| Only posting dates | Ask; `--use-posting-dates`; each row stays flagged until `confirm_date`. |
| Ambiguous date format / unproven sign | Ask; pass the confirmation with the user's words. |
| Scanned PDF | No text: say OCR is not supported; ask for a text PDF, CSV/XLSX export or the figures. |
| Interpretation rejected | Fix your reading from the cited lines; never change numbers to make totals fit. If the document itself doesn't add up, tell the user. |
| Foreign-currency transaction | Ask what was charged in the base currency (`fx_amount`). No rates. Transfers between own accounts need no amount. |
| Card repayment | Both sides are transfers. Spending comes from the card statement lines. |
| Travel-card load | Self-transfer on both sides. The card's purchases are expenses (with base amounts from the user). |
| Shared housing | Ask the final personal share for each housing bill and the month's total (`finalPersonalHousing`); the preview checks Rent equals it. A flatmate's transfer is `money_received`. |
| Shared expense, user paid | `shared_expense` with the exact split the user states; reimbursements later settle receivables. |
| Someone else paid | `shared_expense` with `txnId: null`, `paidBy: <name>`, `total`; only the user's share counts; a payable is created. |
| User gives their final share (no money owed) | `personal_share` decision — used exactly as given; no participant or receivable. Only when the user wants the others' part tracked as owed: `shared_expense` with `split.method: personal_share`. |
| Expense paid to a person, also to appear under Sent | Classify by purpose, then `report_movement sent`. Counted once in expenditure; listed in both sections. |
| Manual item without a date | Ask; if the user says to use a month-end (or other) accounting date, `dateBasis: assigned`. |
| Reimbursement larger than owed | Refused. Ask what the extra is and classify it separately. |
| Cash purchases (withdrawal policy) | Already counted at withdrawal; do not add them. |
| Refund in a later month | Negative expense in its own month, original category. |
| Partial refund | Negative of the refunded amount only. |
| Interest, gifts, P2P money in | Ask: income, reimbursement, gift (`money_received`), loan? |
| Investment withdrawal | `investment` (negative); not income. |
| Salary not matched | Ask; add the income source with its keywords (`add_income_source`). |
| New account mid-flow | `add_account`, then collect its statement for the month. |
| Correction "for next time" | Confirm explicitly before `scope: permanent`. |
| Change after approval | `reopen` with the user's reason → draft revision (v1 stays official everywhere); decisions; new preview showing official vs draft; explicit approval → v2. |
| User abandons a revision | `cancel-revision`: the month's records return to exactly how they were; v1 unchanged. Rules or categories created during the revision are configuration — mention them so the user can archive them. |
| Housing bill not on any statement (e.g. rent paid in cash or by a partner) | The confirmed total will not match Rent: add a `manual_entry` with the user's evidence, then its personal amount. |
| Credit-balance refund | Ask which accounts it moved between; usually `internal_transfer` on both sides. |
| Statement/promotional credit tied to one purchase | Rewards by default; `merchant_refund` in that purchase's category only if the user says so. |
| Investment account statement and bank statement show the same contribution | Counted once (on the bank side); the investment-account record is its matching transfer. |
| Buy/sell inside an investment account | Informational — counts nothing. |
| Money back from an investment | Ask: returned capital (`investment`, negative) or income (`income` with an income source). |
| Currency fee not naming a purchase | Ask which purchase (`link_fee`), or keep Miscellaneous with a `classify` decision. |
| User wants several rows as one | Only with explicit authorisation: `consolidate` with `confirmConsolidation: true`. |
| Document arrives after the mandatory questions | The source gate reopens; confirm sources again and re-ask the mandatory questions. |
| Preceding-month workbook in the user's own layout | `history` to inspect; confirm mapping and labels; imported months are drafts until each preview is approved. |
| Historical amount not a whole number of cents (`=120.25/2`, float artefacts) | Refused with sheet, Excel row and formula. Ask the user for the exact amount; pass it in `confirmedAmounts` with their words. Never round for them. |
| Historical workbook unreadable | Explain which rows/columns fail; do not import partially. The original file is untouched. |
| Records changed after preview | Approval is refused; regenerate and show the new preview. |
