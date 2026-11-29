# Historical workbook migration

For people who already keep their finances in Excel. MoneyBhai imports their
history, their categories and the way they classify money, and then applies
that understanding to the next months they reconcile from statements.

**Entry points**
- "Import existing finances" on the Welcome screen and the Start page. A new user first creates a profile, then continues to the import.
- Settings → Your data → "Import historical financial workbook".

Both open the same wizard at `/migrate`, which is not a tab; the app still has five tabs. Restoring a MoneyBhai-exported workbook is a separate action (Settings → Your data → "Restore months from a MoneyBhai workbook").

## Privacy

- The workbook is read **in the browser** (ExcelJS reads the stored cell values; macros and external links are never run).
- It is never uploaded and never sent to any AI provider. The whole flow works with no API key.
- The original file is never changed. Every adjustment (derived columns, rows left out, confirmed amounts) is applied to copies and recorded in the import statement.

## The wizard

1. **Workbook.** Choose an `.xlsx` file. A MoneyBhai export is redirected to the restore action.
2. **Sheets.** Each sheet is shown with its shape (table, text or summary), date range, columns, categories, summary or formula rows, and any currency mentioned. The user sets its role:
   - expenses (and refunds);
   - income;
   - Other Entries;
   - written rules;
   - category list;
   - skip.

   Summary and calculation sheets are suggested as "skip". Sheet names and column positions are never assumed: tables are recognised from header words or from the values themselves (dates and amounts).
3. **Columns.** There is one mapping per header layout. The user can correct every proposed column: date, description, a single amount or separate debit and credit columns, type, category, subcategory and account.
   - **Signs and ambiguous dates are never guessed.** The user must choose what a positive amount means, unless a Type column decides the direction. When the dates fit more than one format, the user must choose the format.
4. **Labels.** Each workbook label is shown with its row count:
   - **Types.** Labels map to MoneyBhai types, or to "let MoneyBhai ask". In sheets without a type column, a label is derived from each row's direction and category (for example "Money in: Pets › Food"), so a refund or a salary in an expense ledger can be told apart.
   - **Accounts.** Labels map to existing accounts, to a new account, or to the default account.
5. **Categories.** Each category is kept as the user's own, mapped to an existing category, or nested as a subcategory. Only exact names are suggested as matches, so nobody is forced into the six defaults.
   - Names must be unique, so a subcategory whose name exists elsewhere becomes "Food (Pets)". The preview shows the final names before anything is created.
   - Rent and Miscellaneous keep their protected roles.
6. **Check and import (nothing written yet).** This step shows:
   - transactions per month, with money in and money out;
   - total and summary rows excluded;
   - amounts computed by formulas, kept with the formula as provenance;
   - the workbook's own totals compared with the imported rows (mismatches are shown, never balanced with an invented row);
   - unreadable rows, which the user can leave out with a reason;
   - amounts with more decimal places than the currency allows (split formulas such as `=120.25/2`, or floating-point artefacts such as `1.2799999999999994`), which are **rounded automatically** to the currency's precision. Rounding is half-up (half away from zero for negatives such as refunds) and uses exact decimal arithmetic, never floating point. A non-blocking summary lists every rounding with its original value, the amount used and the exact difference, plus the net effect. Each original value, normalised amount and difference is kept in the transaction's provenance and in the import decision for audit. Any rounded amount can be overridden before import, within one minor unit of the cell; larger corrections belong in the review;
   - genuinely missing or invalid amounts (a formula with no stored result, text such as "n/a"), which still need the user: leave the row out, or fix the workbook;
   - overlaps: approved months are never overwritten, and months reconciled from statements are refused.

   Every change is re-checked immediately. Each override, confirmation and left-out row can be edited or undone. Each error is shown with its own reason and an action. Whenever import is unavailable, a "Before importing" list names what is still needed, and Back and "categories and rules only" are always available.

   Going back and forward keeps every mapping, label, category choice, override and exclusion. Unfinished progress before the import is also kept for the browser tab: after an accidental refresh, choosing the same file (same fingerprint) resumes where you left off. The workbook itself is never stored.

   **Import as draft months** uses the existing `importGenericHistory` (one call per layout). Re-importing the same file adds nothing.

   **Categories and rules only** creates the categories and offers rules without creating any financial records.
7. **Review and approve.** This step shows an itemised summary per historical month:
   - transactions, income and personal expenditure;
   - net savings and investments;
   - Other Entries;
   - category subtotals;
   - open items.

   Corrections use the normal Monthly Reconciliation screens for that month. Monthly questionnaires are not repeated for history, but housing rows need the user's explicit confirmation that the recorded amount was their personal amount (or an exact share). The selected months are then approved in one batch with the user's words, through the existing hash-bound approval. Historical months stay marked as "Historical import".
8. **Rules.**
   - **Written rules.** Each rule is shown with its original text and its sheet and row; the user can confirm, edit or reject it. Only a plain "X is Category" becomes an automatic rule. Anything conditional or unclear is kept as guidance in the user's words.
   - **Learned patterns** come from approved records (or, for category-only migration, the mapped rows). A pattern needs:
     - at least two supporting records;
     - at least 80% agreement;
     - a learnable type (expense, refund, income, investment, cash, fees or credits).

     Transfers, money sent or received, reimbursements, shared or excluded items, and rows with personal or housing amounts are never learned. Each proposal shows its pattern, type, category, support, consistency, conflicts and examples. The user can edit the matching text and must choose an income source for income rules.
   - Nothing is activated without approval, and approved rules apply to this profile only. Approved patterns become learned rules, which always rank below explicit rules; conflicts with explicit rules are flagged before approval.
   - The month after the latest approved month is suggested next; the user can pick another.

## Next month

Approved categories and rules apply through the existing rule engine. Classification precedence (`src/lib/finance/classify.ts`):

1. the user's correction on this transaction;
2. this month's adjustment;
3. explicit approved rules: rules built in the Rulebook, and written rules confirmed from the workbook. Among these, the higher priority wins, then the newer rule;
4. approved **learned** rules (historical patterns, `tier: "learned"`). They never outrank an explicit rule, whatever their priority or creation time;
5. account policies (transfers, card repayments, income keywords…);
6. merchant memory from approved months;
7. MoneyBhai's generic merchant rules;
8. AI suggestions (demo only).

Every classified transaction names the rule that applied ("Your rule “…”"). In the Rules step, a proposed pattern that conflicts with an explicit rule (existing, or a written rule kept in the same import) is flagged before approval.

Conditional or unclear written rules are kept as **guidance only**. They are not applied automatically, and the Rulebook says so; to apply one, build a structured rule from it. The Transactions step shows where each classification came from:
- imported rules;
- learned patterns;
- the user's other rules;
- merchant memory from approved months;
- generic rules;
- the user's own decisions;
- AI;
- still open.

Every mandatory monthly question is still asked, including a fresh housing amount, and no amount is carried forward.

## Editing, housing amounts and approval blockers

Nothing decided before approval is final. In Monthly Reconciliation (historical months included):

- **Every answered question has "Edit answer".** An edited answer replaces the earlier one everywhere, including the engine's month-end checks.
- **Every decision can be undone or changed** from the transaction editor:
  - classification, exclusion and housing or personal amounts;
  - duplicate, posting-date, "not shared" and base-currency decisions;
  - a manual entry's description, amount, date and comment. Its ID stays the same, so its other decisions are kept.
- **Changes take effect immediately.** The preview is always recalculated from the engine. "I have reviewed the preview" applies only to the preview that was on screen: after any change it is cleared, with a note to review again. The preview hash covers manual-entry edits, so an approval of an outdated preview is refused.

**Housing.** The housing question has an editable field for each housing expense the user listed (never hardcoded), and the total is calculated from them.
- **Text input:** a sentence such as "Rent: USD 1022, Electricity 58…" can be read into those fields. The reading is shown for review, and anything not understood is listed rather than guessed.
- **Linking payments:** each amount is linked to its payment. That can be a statement transaction (for example, a transfer to the landlord), an existing manual entry, or a new manual entry the user adds with its account and date. The payment then counts at the user's amount, once.
- **The summary** shows the amounts recorded in statements, the manual entries, the confirmed amounts, what is not counted (others' part) and what is counted.
- **Unlinked housing payments** are still asked about, so nothing is counted twice.
- **The housing check** compares the confirmed total with the housing counted (Rent with its subcategories, plus linked payments). It shows expected and actual amounts.
- Nothing is carried over from another month.

**Answered is not applied.** Each actionable answer shows whether it has been applied:
- Housing is checked against the records automatically.
- Shared expenses, reimbursements, manual items and other answers list the records that reflect them. The user then confirms "Yes, it is applied" or "Nothing to record". Free text is never interpreted on its own.

**Approval blockers.** While approval is disabled, the preview and each historical month in the migration review list every blocker. Each shows the exact failure, with expected and actual amounts for a failed check, and a direct Resolve or Edit action. Resolving one never changes other decisions.

**Root causes fixed (PR #7 acceptance test):**
1. A personal amount of 0.00 was treated as unresolved. It blocked approval while no open item was listed.
2. An account added after the import left those months unresolvable ("not in the inventory"). Saved records are repaired on load, and the user then confirms the workbook covers the new account.
3. A workbook label without a category outranked the user's rules. A permanent rule chosen for a workbook row did not apply to that row either.
4. "Was this shared?" had no answer button.
5. The housing answer was only a total, cross-checked against the Rent category. A housing payment made by transfer, or in another category, showed Rent as 0.00, and the answer could not be changed.
6. Edited answers were not reflected in the engine's month-end checks.
7. Updates made in quick succession could overwrite each other.
8. **"Decide → category → Save" did not clear a historical row** (found after `518d79b`). The classification was saved and took precedence. However, the row was listed for a question a classification cannot answer:
   - **"Same payment in two documents?"** Two rows on different sheets of the workbook with the same account and amount within 3 days, such as an Other Entries row and a month-sheet row.
   - **"Possible duplicate"**: the same merchant and amount within 3 days.

   Decide opened only the classification editor, so the item stayed listed and the month could not be approved. Now the editor lists every open item for the transaction and answers these directly (separate payments, or the same payment — leave out the later one), and Transactions offers the same buttons. After a save, the editor stays open while anything is still open for that transaction. Existing drafts need no migration: the earlier decisions are kept, and the remaining items can now be answered. It is covered by a frozen fixture of state saved by the previous version (`fixtures/synthetic/migration/legacy-historical-drafts.app.json`) in unit and Playwright tests.

## Supported structures (tested with synthetic workbooks)

| Structure | Example (`fixtures/synthetic/migration/`) |
|---|---|
| One sheet per month, with a title row, serial-number formulas, a Total row, positive expenses, negative refunds and a "Paid via" column | `classic-tracker-2026-06-to-08.xlsx` |
| A separate Income sheet (positive amounts) | same file |
| An Other Entries sheet whose Type column decides the direction (Sent, Received, Transfer, Investment) | same file |
| A written rules sheet | same file |
| One ledger sheet with Debit and Credit columns, Bucket and Sub-bucket, card labels and income credits mixed in | `custom-ledger-2026-04-to-05.xlsx` |
| Notes, and pivot or summary sheets (skipped) | same file |

Regenerate the fixtures with `npm run fixtures:migration`.

## Limits (v1.0)

- Excel `.xlsx` only (not `.xls`, `.xlsm` or CSV workbooks). One currency per profile; sheets in another currency are not converted.
- Formula results are the values Excel stored. A formula without a stored result is reported as an unreadable row (leave it out or fix it in Excel), never recalculated.
- Each layout has one mapping. Rows within a sheet cannot be given different signs other than through a Type column or debit and credit columns.
- A stated total is compared only for single-amount layouts. A fractional stated total (for example `=SUM(...)` → 1749.915) is compared at currency precision, allowing for the rounding of its rows.
- The skill CLI (`npm run skill -- history`) keeps its stricter contract: without `roundToCurrency`, fractional amounts still need an explicit confirmation.
- The original workbook's layout, formatting, formulas and charts are not reproduced. Exports use MoneyBhai's standard workbook and PDF.
- Rule learning is deliberately conservative. A merchant described differently in the workbook and in the bank statement needs its matching text edited before approval.
- MoneyBhai's existing merchant memory (exact merchant → category from approved months) also applies to new statements. It is shown separately in the classification summary.
