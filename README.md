# MoneyBhai

**Your Money. Your Clarity. Your MoneyBhai.**

MoneyBhai turns your own bank, card and wallet statements into an exact,
human-approved monthly record: income, personal spending by category,
investments, money sent and received, and savings. Statements are read in
your browser, and records stay on your device. No AI service is needed. Every
figure comes from a deterministic engine that uses integer minor units.

> **Status: v1.0 hackathon release candidate.** Five-tab app, local-only records, optional runtime AI (off by default).
> Scope: [docs/RELEASE_SCOPE.md](docs/RELEASE_SCOPE.md) · status: [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md) · deploy: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## The app

| Tab | What it does |
|---|---|
| **Overview** | KPIs, monthly and cumulative charts, categories (including zero ones), a category × month matrix, comparison and calculated insights. It uses **approved months only**. Filters: lifetime, year, month, custom range, account and category. Downloads: an Excel workbook and a PDF report. |
| **Monthly Reconciliation** | Eight stages in a five-step wizard: choose month → documents (CSV, XLSX, text PDF, pasted rows, manual entries) with confirmed mappings → sources and coverage → mandatory questions → transaction questions → editable itemised preview → explicit approval → versioned revisions. |
| **All Transactions** | Search and filters, source evidence, manual entries, reclassification (this transaction, this month, or a permanent rule), exact personal shares, reporting under Other Entries, exclusion with a reason, and bulk changes. Approved months are read-only until you revise them. |
| **Rulebook** | Categories: add, nest as subcategories, rename, redefine, merge, archive. Rules: build a structured rule or write one in your own words; archive or turn off rules created from your corrections. |
| **Settings** | Profile facts, housing and cash policies, accounts, income sources, AI status and privacy, backup and restore, restoring months from a MoneyBhai workbook, demo reset, and profile deletion (with warnings). |

Already keep your finances in Excel? **Import existing finances** maps your own workbook in the browser: history, categories and the way you classify money, all reviewed and approved by you. See [historical migration](docs/HISTORICAL_MIGRATION.md).

First run offers **Start My Finances**, an empty profile you set up yourself
(any currency, time zone, accounts, income, housing or none, and custom
categories). It also offers **Explore Demo**, a labelled synthetic profile
kept apart from yours that you can reset at any time.

What MoneyBhai never does: guess dates, signs, currencies or exchange rates;
invent transactions; assume splits; approve a month for you; upload your
statements. Money Owed and Bills & Obligations are permanently out of scope.

## Try it

```bash
npm install
npm run dev          # http://localhost:3000
```

Click **Explore Demo** and choose **Use the demo's synthetic statements**.
Confirm the date format and direction, then confirm the sources. Answer the
month-end questions, decide each transaction and approve. The **Overview**
then shows income A$420.00, expenses A$338.60 and a savings rate of 19.38%.

## Development

Requires Node.js 22. Built entirely in Claude Code's cloud environment.

```bash
npm run verify       # lint, typecheck, unit tests, production build, Playwright (desktop + mobile)
npm run skill -- help   # the reconciliation skill's CLI (same library as the app)
```

| Folder | Contents |
|---|---|
| `src/lib/reconciliation/` | Reconciliation workflow (skill library) used by both the app and the CLI |
| `src/lib/finance/` | Pure financial engine (integer minor units) |
| `src/lib/app/` | App state (profiles, demo, backup), Overview model, line reader |
| `src/lib/ai/`, `src/app/api/ai/` | Optional runtime AI (provider-independent; Gemini adapter) |
| `src/components/screens/`, `src/components/reconcile/` | The five tabs and the reconciliation stages |
| `fixtures/` | Synthetic statements and expected results only |
| `tests/`, `e2e/` | Vitest and Playwright tests |

## Documentation

[Release scope](docs/RELEASE_SCOPE.md) ·
[Project status](docs/PROJECT_STATUS.md) ·
[Product spec](docs/PRODUCT_SPEC.md) ·
[Reconciliation skill](docs/RECONCILIATION_SKILL.md) ·
[Runtime AI](docs/RUNTIME_AI.md) ·
[Financial rules](docs/FINANCIAL_RULES.md) ·
[Architecture](docs/ARCHITECTURE.md) ·
[Test plan](docs/TEST_PLAN.md) ·
[Data storage](docs/DATA_STORAGE.md) ·
[Deployment](docs/DEPLOYMENT.md)

All data in this repository is synthetic. MoneyBhai uses free tiers and open-source software only.
