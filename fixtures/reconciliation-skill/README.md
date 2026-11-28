# Reconciliation skill fixtures (synthetic)

Everything here is **fictional**: the person (“Alex”), the institutions (Lotus Bank,
Orbit Bank, Wanderlust, BrightFund), account numbers, merchants and amounts.
Regenerate the documents with `npm run skill:fixtures` (deterministic).

## `documents/` — deliberately unfamiliar formats

| File | Format | What it exercises |
|---|---|---|
| `lotus-bank-savings-2026-09.csv` | Bank CSV: metadata lines, `DD/MM/YYYY`, Withdrawal/Deposit columns, running balance, closing-balance footer | salary, rent and electricity (shared housing), card repayment, SIP investment, P2P reimbursement, flatmate's rent share, own-account transfer to a forex card, ATM cash, interest, refund, learned and unknown merchants |
| `lotus-bank-savings-2026-09-15-to-30.csv` | Second download of the same account, overlapping 15–30 Sep | overlapping records are not double counted |
| `orbit-credit-card-2026-09.xlsx` | Card XLSX: metadata rows, real Excel dates, unsigned amounts with a `Dr / Cr` column, formula total row | shared dinner, refund, cashback, card repayment credit, a row dated in August (outside the month), two genuine identical coffees on one day |
| `wanderlust-travel-card-2026-09.pdf` | Text-based PDF, USD, `DD MMM YYYY`, DR/CR suffixes, stated totals and balances | LLM-interpreted rows validated line-by-line, foreign currency needing user-confirmed INR amounts, travel-card load (self-transfer) |
| `notes-september-2026.txt` | The user's written notes | an expense someone else paid (share only), cash already counted at withdrawal |
| `expense-tracker-2026-jul-aug.xlsx` | The user's own historical tracker (generic layout: positive amounts + Type, “My share”, formula totals) | historical import and learned classifications |

## `scenario/` — recorded inputs for deterministic tests

In a real session Claude writes these from the conversation. Here they are
recorded so the end-to-end test is repeatable:
`onboarding.json`, `interpretation-wanderlust-2026-09.json` (the PDF rows, each
citing its page and line), `suggestions.json` (provisional classifications),
`clarifications*.json` (the user's answers) and `decisions.json` (the user's
decisions, each quoting the user).

## `expected.json`

Totals computed **by hand** from the documents and answers, independently of the
engine. `tests/reconciliation-skill.test.ts` checks the skill against them.
