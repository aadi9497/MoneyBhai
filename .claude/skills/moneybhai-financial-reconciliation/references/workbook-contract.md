# Consolidated workbook contract

Built by `buildConsolidatedWorkbook` (`src/lib/reconciliation/workbook.ts`)
from the same approved ledger as the JSON outputs. Written only after approval
(or `export`), and only if the re-opened file passes `validateConsolidatedWorkbook`.

## Sheets — exactly these, in this order

1. **Overview** — key figures (total income, personal expenditure, net savings, savings rate, net investments, approved months, transactions); monthly summary and trend (income, expenditure, net savings, savings rate, investments, other received/sent, rewards, cumulative savings, change vs previous month, transactions) with formula totals; category matrix (reporting categories × months, formula totals); validation checks.
2. **Master Data** — every approved entry. Columns: Date, Month, Approved version, Account, Account ID, Description, Merchant, Type, Type code, Category, Category ID, Reports under, Amount (base), Original currency, Original amount, Expense, Income, Investment, Other received, Other sent, Rewards, Decision source, Decision layer, Reason, Note, Provenance, Shared expense ID, Transaction ID, Date basis, Reported sent (informational), Reported received (informational), Personal amount, Adjustment reason. The codes and IDs make the workbook restorable exactly (workbooks without the last five columns still restore).
3. **Income** — income entries.
4. **Other Entries** — entries that are neither expense nor income (transfers, repayments, investments, other money, rewards, exclusions), plus expense- or income-bearing payments the user reports as money sent/received (“Also counted as” says where they count, once). Received/Sent columns total the Other Entries figures.
5. **Rulebook** — categories (definition, parent, status, merged into), rules in the user's words with how each is applied, policies.
6. **One sheet per approved month**, named like `Sep 2026` — itemised expenses (formula total), category totals, month summary.

**Never created:** Money Owed, Outstanding Money, Bills & Obligations, a
separate Summary or a separate Category Matrix sheet. (Receivables and
payables are in `reconciliation.json`.)

## Validation (re-reading the saved file)

Sheet names and order; no forbidden sheets; Master Data row count, expenditure,
income and investments = the approved ledger; Income sheet = lifetime income;
each month sheet's itemised rows and totals row = that month's approved
expenditure; Overview income and expenditure per month = approved snapshots.
The model's own checks (per-month snapshot = entries, category totals =
expenditure, lifetime = Master Data, matrix = expenditure) appear on Overview.

## Historical workbooks

- **MoneyBhai format** (this contract): `history --file` restores approved months exactly (IDs, contributions, versions) after the user confirms, and checks the rows against the workbook's own Overview. Edited workbooks that no longer reconcile are refused. Months already approved in the workspace are never overwritten.
- **Other formats**: transaction sheets are detected (summary and matrix sheets are not imported); the user confirms a column/label mapping (type, category, account, personal-share columns); rows that cannot be read are refused; summary rows — those holding an **aggregating** formula (SUM, SUMIF, SUBTOTAL…, a range, a link to another sheet, or several cells of the same column) or a Total/Balance label — are never imported and are checked against the rows. A formula that only computes its own row (a serial number such as `=A14+1`, a running balance, an amount such as `=400.5+25`) does not make the row a summary: the row is imported and the formula is kept in its provenance. An amount that is not a whole number of minor units (`=120.25/2` → 60.125, or an Excel float artefact such as 0.30000000000000004) is refused with its sheet, Excel row and formula; the user states the exact amount, passed in the mapping's `confirmedAmounts` (`{sheet, row, amount, userStatement}`, within one minor unit of the cell — it settles precision, never changes an amount), and recorded in provenance; the months are imported as **drafts** and each becomes official only after its preview is explicitly approved.
- The original file is **never modified**. If a layout cannot be imported safely, say so and keep the records as they are rather than forcing them in.

## Revisions

While a month has a draft revision in progress, the workbook reports its latest
**approved** version (Overview row 3 says which month is under revision and that
its approved version remains official). The draft never appears in the workbook.

## Pending (not implemented in this phase)

- **Original workbook format preservation**: the user's own workbook layout is not reproduced or updated in place. Its data can be imported (generic mapping) and the skill produces a new workbook in this standard format; the original file is left untouched.
- **Excel charts**: not embedded (the current library, ExcelJS, cannot write charts). Trends are tables. Adding charts would need a different approach; no library migration is planned in this checkpoint.

Amounts are Excel numbers (Excel's own float representation); the JSON
outputs keep exact minor units.
