# MoneyBhai

**Your Money. Your Clarity. Your MoneyBhai.**

MoneyBhai is a personal finance manager. It turns bank and card statements
into a trustworthy, human-approved monthly ledger. It separates real spending
from transfers, refunds, reimbursements and shared expenses, tracks who owes
whom, and will automate reports and reminders.

> **Status: Phase 1 of 4 complete.** The demo runs in the browser with
> synthetic data only. v1.0 is local-only: records stay on this device and
> browser. Scope: [docs/RELEASE_SCOPE.md](docs/RELEASE_SCOPE.md) · status: [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md).

## What works today (Phase 1)

- **CSV import on your device.** Pick an account, choose a file or a sample, check the suggested column mapping, preview and import. Files are never uploaded.
- **Deterministic reconciliation.** Exact minor-unit arithmetic, calendar-month accounting, refunds as negative expenses, card repayments and own-account transfers excluded from spending, investments tracked separately, and a cash-withdrawal policy you choose.
- **Rule engine** with the spec's precedence, plus three correction scopes: this transaction, this month, or a permanent rule.
- **Deduplication.** Re-importing the same file, or an overlapping one, adds nothing. Genuine identical purchases are kept, and uncertain duplicates are flagged.
- **Review Centre.** Every open question says why it needs you: classification, shared expenses, housing shares, currency conversions, duplicates, coverage gaps and the four month-end questions.
- **Shared expenses and Money Owed.** Equal, exact and percentage splits that always add up exactly; receivables and payables; partial and full settlements; waivers; reimbursements that never count as income.
- **Monthly approval.** Itemised preview, approve, lock, reopen with version history, and an approved master ledger.
- **Two synthetic demo profiles.** "Sam" has three months and 22 edge cases; the second profile is the mandatory acceptance test. You can reset the demo at any time.

## Try it

Open the app, click **Load sample statements**, then work through the
**Review Centre** and approve the month. To check the mandatory acceptance
test by hand, switch the profile to **Acceptance Test (Demo)**. The expected
figures are: Income $3,000, Expenses $1,120, Net savings $1,880, Savings rate
62.67%, Investments $400, Owed to you $60.

## Development

Built entirely in Claude Code's cloud environment. Requires Node.js 22.

```bash
npm install
npm run dev          # http://localhost:3000
npm run verify       # lint, typecheck, unit tests, build, browser tests
```

| Folder | Contents |
|---|---|
| `src/lib/finance/` | Pure, tested financial engine |
| `src/components/screens/` | Application screens |
| `fixtures/synthetic/` | Synthetic statements, acceptance fixture and manifest |
| `tests/`, `e2e/` | Vitest and Playwright tests |
| `docs/` | Specification, architecture, rules, schema, plans |

## Documentation

[Product spec](docs/PRODUCT_SPEC.md) ·
[Architecture](docs/ARCHITECTURE.md) ·
[Financial rules](docs/FINANCIAL_RULES.md) ·
[Database schema](docs/DATABASE_SCHEMA.md) ·
[Build plan](docs/BUILD_PLAN.md) ·
[Test plan](docs/TEST_PLAN.md) ·
[Data storage](docs/DATA_STORAGE.md) ·
[Integrations](docs/INTEGRATIONS.md) ·
[Deployment](docs/DEPLOYMENT.md)

All data in this repository is synthetic. MoneyBhai uses free tiers and open-source software only.
