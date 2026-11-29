# Document intelligence

Goal: every transaction row of every document, exactly as printed, with
nothing invented and nothing left out.

## Identify the document first

From the content (not the file name): institution and account (match it to a
configured account by alias, last four digits and currency — ask if unsure),
document type (statement, mini statement, receipt, notes, export), statement
period and whether it is printed, currency, and which lines are transactions
versus headers, balances, totals, summaries, adverts or notes.

If the account is not configured, ask whether it is the user's own and add it
(`add_account`) — never attach a document to the wrong account.

## Tabular files (CSV, XLSX)

`inspect` reports each column's role inferred from header **and** values, the
amount layout, date-format candidates and sign evidence. Your job:

- Check every role against the samples. Wrong role → pass a mapping override
  (`--mapping override.json`, e.g. `{"descriptionColumn": 3, "referenceColumn": null}`).
- Layouts supported: one signed amount; separate debit/credit columns; an
  unsigned amount plus a direction column (DR/CR, Debit/Credit, Paid in/out,
  Soll/Haben…); DR/CR suffixes; currency symbols; decimal commas; parentheses.
- **Ambiguous dates** (every day ≤ 12): ask which format; pass `--date-format` with the user's words.
- **Unproven sign** (no running balance, direction column or unanimous bank type): ask whether a positive number is money in or out.
- **Posting dates only**: ask before using them (`--use-posting-dates`).
- Running balances are reconciled automatically; a failure means rows are missing or a sign is misread — investigate, don't override.
- Workbook rows with an aggregating formula (SUM/SUMIF/SUBTOTAL, ranges, links to other sheets) or “Total/Balance” labels are summaries and never imported. Formulas that compute only their own row (serial numbers, running balances, `=400.5+25`) keep the row as a transaction.
- Statement period: if printed in the file, pass the exact text as `--period-evidence`; otherwise ask the user and pass `--period-statement`. Row dates alone never prove coverage.

## PDFs and text (receipts, notes)

`inspect` prints numbered lines per page (text-based PDFs only; scanned PDFs
have no text — say so and ask for an export or the figures). Write an
interpretation JSON (schema in data-schemas.md):

- One row per transaction line: `page`, `line`, `dateText` and `amountText`
  **copied exactly** from that line, `description` copied exactly from the line
  (or continuing onto the next two lines), `direction` plus the
  `directionEvidence` you relied on (DR/CR suffix, minus sign, column heading,
  "Payment received" wording on a card statement…).
- `dateKind: "posting"` when only a posting date is printed.
- Every other line that has a date and an amount (balances, totals, period
  lines, interest summaries, minimum-due lines) goes in `ignoredLines` with a reason.
- `statementPeriod` and `statedTotals` (opening/closing balance, total money
  out/in) with their exact line evidence whenever the document prints them.

`extract --interpretation` then checks deterministically that each cited line
contains the date, amount and description, that DR/CR markers agree with the
direction, that no transaction-looking line was skipped, and that the stated
totals and balances reconcile to the minor unit. Any failure rejects the whole
document — correct the interpretation (or ask the user); never edit numbers to fit.

## Receipts and written notes

They are usually **evidence about existing transactions** (who shared a bill,
what a payment was for). Use them in questions and decisions. Add a
`manual_entry` only when the payment appears on no statement, with
`evidence` naming the file and line, and only after the user confirms. The
manual-entry check refuses an entry when a payment with the same amount exists
within 3 days on any account unless the user confirms it is separate.

## Bank-provided details

Bank transaction types, categories, memos and references are kept on each
transaction. Use them as evidence for your suggestions; they never override the
user's rules or decisions.
