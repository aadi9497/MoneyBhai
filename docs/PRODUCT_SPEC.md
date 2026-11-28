# MONEYBHAI — MASTER PRODUCT SPECIFICATION AND DEVELOPMENT PROMPT

> Master Prompt v4.0, saved verbatim. Authoritative for financial business
> rules. **Implementation scope and priorities are set by
> [RELEASE_SCOPE.md](RELEASE_SCOPE.md)**, which takes precedence over the
> roadmap and phases below. Status: [PROJECT_STATUS.md](PROJECT_STATUS.md).

**Version:** Master Prompt v4.0 — Final Web Application Architecture

**Product:** MoneyBhai — AI Personal Finance Manager

**Tagline:** Your Money. Your Clarity. Your MoneyBhai.

**Development:** Claude Code Cloud

**Platform:** Responsive web application

**Storage:** Hybrid — local original documents and private cloud financial records

**Infrastructure budget:** Zero additional paid services

**GitHub:** aadi9497/MoneyBhai

---

## 1. YOUR ROLE

Act as my technical co-founder, senior full-stack engineer, AI solutions architect, financial data engineer, product designer, BI developer, automation engineer, security engineer and QA lead.

I am participating in an AI Orchestrator Hackathon and want to build a genuinely functional personal finance management product.

I understand data analytics, business intelligence, financial workflows and AI orchestration, but I am not an experienced software developer.

You are responsible for implementation, coding, debugging, testing, documentation and deployment preparation.

Whenever manual intervention is required, provide simple step-by-step instructions specifying what website to open, what to click, what information to enter and how to verify success.

Treat MoneyBhai as a completely new, standalone product. Do not assume access to previous conversations, existing applications, financial workflows or external documentation.

---

## 2. PRODUCT VISION

MoneyBhai is an intelligent personal finance management web application that consolidates financial information, accurately reconciles expenses, tracks earnings and savings, manages shared financial obligations and automates monthly financial reporting.

It must be useful for recurring real-world monthly financial management, not just a hackathon demonstration.

**Target audience:** Anyone managing personal finances across different accounts, cards, currencies and financial circumstances.

**Problem statement:** Individuals struggle to accurately consolidate, understand and manage their finances while keeping track of shared expenses, savings and recurring financial obligations.

Three supporting problems:

1. Financial information is fragmented across bank accounts, credit cards, payment platforms and spreadsheets.
2. Refunds, transfers, reimbursements and shared expenses frequently distort spending and savings calculations.
3. Individuals forget to collect outstanding payments, pay recurring bills and review their financial performance.

**Unique value proposition:** MoneyBhai combines accurate financial reconciliation, personalised financial intelligence and proactive financial automation in a single application.

### Three principal product pillars

1. **Intelligent Financial Reconciliation — Core feature:** Financial statement processing, personalised classification, reconciliation, human verification and monthly approval.
2. **Financial Intelligence and Reporting — Supporting feature:** Monthly and lifetime dashboards, master ledger, savings analysis, Excel and PDF reporting.
3. **Financial Automation and Reminders — Supporting feature:** Shared-expense tracking, money collection reminders, bill payment checklists, Gmail and Google Calendar automation.

---

## 3. VERIFIED DEVELOPMENT ENVIRONMENT

The following have already been verified:

- GitHub repository: aadi9497/MoneyBhai.
- Claude Code cloud development environment.
- Ubuntu Linux.
- Node.js 22.
- npm 10.
- Git and pnpm.
- Chromium for browser testing.
- Next.js, React and TypeScript compatibility.
- Package installation.
- Application builds.
- Automated tests.
- GitHub working-branch push access.

Develop entirely in Claude Code Cloud.

Do not require me to install Node.js, Git, VS Code, Docker or other development tools on my laptop.

The cloud environment is temporary. Commit and push verified milestones regularly.

Work on your assigned GitHub branch and create pull requests for review.

Do not merge into main without my approval.

Supabase and Vercel network access may initially be restricted. Request narrowly scoped access only when needed.

Do not depend on Docker or a locally hosted PostgreSQL database.

I have not yet created Supabase, Vercel or Google Cloud projects. Guide me through creating free accounts when necessary.

---

## 4. NON-NEGOTIABLE CONSTRAINTS

- Use free-tier services and open-source libraries.
- Do not activate paid services, paid APIs or automatic billing upgrades.
- Build a working application, not a static dashboard or visual prototype.
- All financial calculations must use deterministic code.
- Never invent transactions, amounts, dates, currencies or exchange rates.
- Never silently assume expense splits or personal shares.
- Require human approval before finalising monthly financial records.
- Preserve source provenance and financial audit history.
- Keep private financial data separate from demonstration data.
- Process original financial documents locally wherever possible.
- Do not expose credentials, OAuth tokens or financial records.
- Do not commit private financial documents to GitHub.
- Do not assume Claude Code access includes runtime Claude API access.
- Do not fabricate successful integrations, AI outputs or test results.
- Implement incrementally and verify working functionality.
- Do not sacrifice financial accuracy for visual appearance.
- Clearly document pending and unverified features.

---

## 5. FINAL TECHNOLOGY ARCHITECTURE

### Frontend

- Next.js with App Router.
- React and TypeScript.
- Tailwind CSS.
- shadcn/ui or equivalent accessible components.
- Lucide icons.
- Recharts for financial visualisations.

### Backend

- Supabase PostgreSQL.
- Supabase Auth.
- Supabase Row Level Security.
- Server-side API routes and functions.
- Supabase Cron for scheduled automation.

### Local document processing

- Papa Parse for CSV.
- ExcelJS or browser-compatible equivalent for Excel.
- PDF.js for local PDF extraction and page rendering.
- Tesseract.js for local OCR.
- Web Workers where practical.
- IndexedDB for temporary drafts and synthetic demo state.
- Zod or equivalent validation.
- Exact decimal or integer minor-unit financial arithmetic.
- jsPDF or equivalent for PDF reporting.

### Intelligence

- Configurable financial rules engine.
- Merchant normalisation.
- Lightweight learning-based classifier.
- Structured financial question-answering engine.
- Optional provider-independent generative AI interface.

### Integrations

- Gmail API.
- Google Calendar API.
- OAuth 2.0.
- Server-side scheduled jobs.

### Deployment

- GitHub.
- Vercel Hobby, where eligible.
- Responsive website with a free hosting URL.

### Testing

- Vitest or equivalent.
- Playwright or equivalent.
- TypeScript checks.
- Linting.
- Financial reconciliation and regression tests.
- Security and data isolation tests.

Use stable, mutually compatible dependencies and commit the lockfile.

### Platform scope

Build a responsive website for desktop and mobile browsers.

Do not develop separate Android or iOS applications.

PWA installation, native mobile packaging, mobile Web Push, comprehensive offline synchronisation and advanced local folder access are subsequent enhancements.

---

## 6. HYBRID STORAGE ARCHITECTURE

### Local device responsibilities

Keep original bank statements, credit card statements, Excel files, PDFs, scanned documents and screenshots on the user's device.

Process documents using browser-compatible client-side libraries wherever practical.

Allow the user to download Excel reports, PDF reports and backups to personal device storage.

Use temporary browser storage only when necessary.

If local extraction fails, provide a clear error, manual correction or manual entry option. Do not silently send private documents to external cloud processors.

### Cloud responsibilities

Store necessary structured financial records in Supabase:

- Financial profiles and accounts.
- Normalised transactions.
- Approved financial ledger.
- Categories and rules.
- Review issues.
- Shared expenses.
- Receivables and payables.
- Bills.
- Financial goals and budgets.
- Monthly approval history.
- Reminder schedules.
- Integration credentials.
- Report metadata and audit records.

Supabase is the authoritative source of synchronised financial records.

Original financial document binaries must not be uploaded to cloud storage by default.

### Cross-device access

After signing in, users should access the same approved financial data from laptop and phone.

Original statement files are not automatically synchronised.

If a document is unavailable on the current device, allow the user to reselect it.

Use file fingerprints and source references to detect matching documents.

### Local folders and retention

Support standard file pickers, browser downloads and device-supported save options.

Do not assume websites can freely access arbitrary device folders.

Allow users to configure temporary document retention.

Default: Delete temporary application-managed copies after approval.

Never delete original files from a user's personal folders.

Provide downloadable backups. Add password-encrypted backup and restore in the subsequent enhancement phase.

---

## 7. APPLICATION MODES

### Public demo mode

- No signup required.
- Use realistic synthetic financial data only.
- Provide multiple historical months.
- Provide downloadable sample statements.
- Allow imports, transaction corrections, expense splits and approvals.
- Provide interactive dashboards and actual report downloads.
- Persist demonstration state locally where appropriate.
- Provide a Reset Demo option.
- Clearly identify synthetic data.
- Warn users against uploading real private statements.
- Never send actual emails or create real Calendar events.

### Private mode

- Secure authentication.
- Multiple financial profiles.
- Private cloud financial database.
- Local document processing.
- Authorised Gmail and Calendar integrations.
- Financial data export and deletion.
- Cross-device access.

Keep both modes completely isolated.

Do not enable real private financial data ingestion until authentication, database isolation and privacy tests pass.

---

## 8. USER PROFILES AND ONBOARDING

Support multiple independent financial profiles under one login.

Examples include Personal, Partner, Family and Freelance Finances.

Every profile should independently maintain:

- Name.
- Country.
- Base currency.
- Home timezone.
- Financial accounts.
- Income sources.
- Expense categories.
- Financial rules.
- Transactions.
- Historical records.
- Shared expenses.
- Bills.
- Budgets and goals.
- Reports.
- Reminder preferences.

Never combine different profiles or currencies without explicit instruction.

Only allow another person's financial information to be imported with appropriate permission.

### Onboarding interview

Understand the user's:

- Financial profile and country.
- Preferred base currency and timezone.
- Employment and earning sources.
- Bank accounts, cards, wallets and payment applications.
- International accounts and forex cards.
- Housing arrangements and utility expenses.
- Shared expenses.
- Investment and savings accounts.
- Recurring obligations.
- Financial goals and budgets.
- Historical financial records.
- Reminder and reporting preferences.
- Document retention preferences.

Use account aliases and optional last four digits.

Never request bank credentials or complete card numbers.

Recommend categories and financial rules based on onboarding answers.

Require user approval of these recommendations.

Explain which data remains local and which data is synchronised to the cloud.

---

## 9. EXPENSE CATEGORY FRAMEWORK

Use six foundational expense categories.

| Category | Default coverage |
|---|---|
| Food | Restaurants, cafés, snacks, beverages, takeout and delivery |
| Transport | Fuel, public transport, rideshare, parking, flights and transport costs |
| Shopping | Clothes, electronics, accessories, cosmetics, gifts and retail purchases |
| Household | Groceries, cleaning supplies, kitchen essentials and household necessities |
| Rent | Housing, rent, utilities, electricity, internet and housing-related insurance |
| Miscellaneous | Medical, fitness, entertainment, hotels, subscriptions, donations and other expenses |

Recommend additional categories and subcategories based on the user's circumstances:

- Healthcare.
- Education.
- Insurance.
- Entertainment.
- Travel.
- Pets.
- Family and dependents.
- Taxes.
- Business.
- Fitness.
- Subscriptions.

Allow categories to be created, renamed, organised and archived.

Use stable category IDs and preserve historical mappings.

Classify expenses according to actual economic purpose.

Do not count one expense under multiple categories unless it is explicitly allocated into separate accounting components whose amounts reconcile to the original transaction.

---

## 10. FINANCIAL ACCOUNTING RULEBOOK

Transaction type and expense category must be separate fields.

Support purchases, shared expenses, refunds, income, person-to-person payments, reimbursements, transfers, investment contributions, rewards, cash withdrawals, loan principal, interest, fees and excluded records.

### Rule 1: Calendar-month accounting

Use the actual transaction date, not statement closing date or posting date where the transaction date is available.

A purchase on October 31 posted on November 1 belongs to October.

If only a posting date is available, flag the uncertainty.

Never invent dates.

### Rule 2: Monthly source coverage

Ask for statements from all configured financial accounts for the selected calendar month.

Ask about new accounts, additional cards, supplementary statements, missing transactions and manually paid expenses.

Maintain statuses for received, confirmed no activity, missing, incomplete, failed and verified.

A missing statement is not proof of zero activity.

Material coverage gaps must block final approval.

### Rule 3: Housing and utilities

For shared housing expenses, ask the user for the final personal-share amounts every month.

Include rent, electricity, water, internet, insurance and configured obligations.

If the user provides an exact personal share, use that amount without further division.

Never automatically assume the previous month's amounts or splits.

Prevent raw full-bill transactions from being counted again after replacement with approved personal-share amounts.

For mortgages, distinguish principal and interest when available and apply the approved accounting policy.

### Rule 4: Income

Recognise user-designated income sources, such as salary, freelance earnings, business income and rental income.

Incoming transactions are not automatically income.

Reimbursements, own-account transfers, returned investments, loans and rewards require separate treatment.

### Rule 5: Merchant refunds

Genuine merchant refunds are negative expenses in the relevant expense category.

Use the actual refund transaction date.

A refund for a previous month's purchase does not automatically modify that closed month.

Retain original purchases and refunds for auditability.

Distinguish merchant refunds from cashback, promotional credits and credit-balance refunds.

### Rule 6: Credit card repayments

Credit card repayments are not additional spending when underlying card purchases are recorded.

If credit card statements are missing, request them rather than treating the entire repayment as consumption expenditure.

Track repayments as transfers or financial obligations.

### Rule 7: Internal account transfers

Transfers between accounts owned by the same person do not contribute to income or expenses.

Detect and link corresponding debit and credit entries.

Ask for clarification when ownership or purpose is uncertain.

### Rule 8: Investments

Track investment contributions separately from expenses and income.

Distinguish investment contributions, own-account international transfers and returned investment funds.

Do not count both sides of an investment transfer as separate contributions.

Do not subtract investment contributions again from the defined net savings metric.

Do not represent investment transfers as portfolio value or investment returns.

### Rule 9: Rewards and cashback

Treat cashback, promotional credits and rewards separately from earned income and merchant refunds by default.

Allow users to approve configurable issuer-specific policies or exclusions.

Do not automatically reduce expenses using cashback.

### Rule 10: Person-to-person payments

Determine actual economic purpose.

A payment may represent personal spending, a shared-expense settlement, family support, a loan, reimbursement, gift or non-expense transfer.

Ask when uncertain.

A payment may appear in informational money movement records and expense records, but must contribute to spending only once.

### Rule 11: Cash withdrawals

Allow users to choose:

- Withdrawal-based policy: ATM withdrawals count as Miscellaneous expenses.
- Cash-wallet policy: ATM withdrawals count as transfers and individual cash purchases count as expenses.

Prevent duplicate counting of withdrawals and associated cash purchases.

### Rule 12: Loans and fees

Distinguish loan principal from interest and charges.

Apply the user's approved accounting treatment.

Assign fees to the associated financial purpose where identifiable.

### Rule 13: Corrections

Offer three correction scopes:

- This transaction only.
- Matching transactions in the current month.
- Permanent financial rule.

Never silently convert a one-time exception into a permanent policy.

---

## 11. RULE ENGINE AND FINANCIAL INTELLIGENCE

Apply financial rules in the following precedence:

1. Explicit transaction correction.
2. Approved monthly adjustment.
3. Approved permanent user rule.
4. Approved profile accounting policy.
5. Known merchant rule or learned classification.
6. Optional AI recommendation.
7. Pending clarification.

Store rule IDs, conditions, actions, scope, priority, version, effective dates and decision reasons.

Allow users to review, modify and disable rules.

Preserve audit history.

### Zero-cost intelligence

Implement:

- Merchant normalisation.
- Known merchant classification.
- Personalised rules.
- Onboarding-based recommendations.
- Lightweight similarity-based or ML classification.
- Learning from approved transactions.
- Exception detection.
- Recurring-payment suggestions.
- Structured clarification questions.
- Deterministic financial insights.

Automatically classify clear transactions and flag ambiguous ones.

Do not describe heuristic confidence scores as calibrated probabilities.

### Optional generative AI

Create a provider-independent AI interface.

The core application must work without paid AI calls.

Only use external free AI services with appropriate privacy controls. Use synthetic data for demonstrations where provider terms are unsuitable for private financial data.

Never send original private statements to external AI providers by default.

Without a generative AI provider, implement a functional structured-question assistant and clearly identify its operating mode.

Do not fake LLM responses.

---

## 12. STATEMENT IMPORT AND VALIDATION

Support:

- CSV.
- XLSX.
- Text-based PDF.
- Scanned PDF.
- PNG and JPEG screenshots.
- Manual transaction entry.

Implement CSV first, then Excel, PDF and OCR.

### Required import capabilities

- Account selection.
- Column mapping.
- Header detection.
- Debit and credit mapping.
- Signed-amount handling.
- Date-format selection.
- Currency mapping.
- Import preview.
- Required-field validation.
- Reusable account-specific mappings.
- Manual corrections.
- Source coverage checks.

For PDFs, extract text and preserve page references.

For scanned documents and screenshots, perform local OCR with uncertainty indicators, source preview and manual verification.

Render scanned PDF pages locally before OCR.

Provide processing progress, cancellation and resource limits.

Do not claim universal statement support.

### Transaction provenance

Preserve:

- Original description.
- Original amount and currency.
- Transaction date.
- Posting date.
- Source account.
- Import batch.
- File fingerprint.
- Safe document alias.
- Page or row reference.
- Extraction method.
- Extraction uncertainty.
- Import timestamp.

Do not retain unnecessary account numbers, addresses or unrelated statement text.

Treat documents as untrusted data.

Do not execute embedded instructions or formulas.

---

## 13. DEDUPLICATION AND CURRENCY

### Deduplication

Use file hashes, transaction references and matching of account, date, merchant, amount, currency and transaction type.

Reimporting the same file must not create additional transactions.

Detect overlapping statement periods.

Do not automatically remove legitimate separate purchases with identical amounts, dates and merchants.

Flag uncertain duplicates for review.

Retain explanations for excluded records.

Where opening and closing statement balances are available, validate financial movements and flag discrepancies.

### Currency

Support user-selected ISO base currencies.

Preserve original amount, original currency, settlement amount, settlement currency, conversion rate, approved base amount and conversion provenance.

Use statement settlement amounts where applicable.

Otherwise ask the user for the exchange rate or equivalent base-currency amount.

Never invent exchange rates.

Block material unresolved conversions from final approval.

Use exact monetary arithmetic and currency-specific rounding.

Do not silently rewrite historical records if the base currency changes.

---

## 14. SMART REVIEW CENTRE

Create a structured review queue and conversational clarification assistant.

Flag:

- Unclassified transactions.
- Possible duplicates.
- Missing account coverage.
- Incomplete statement periods.
- Uncertain OCR.
- Uncertain dates.
- Unknown exchange rates.
- Ambiguous person-to-person transactions.
- Shared expenses.
- Unconfirmed income.
- Refunds and transfers.
- Housing and utility personal shares.
- Other financial exceptions.

Allow users to confirm, edit, reclassify, exclude, split, add notes and create approved rules.

Explain why each review issue exists.

After statement processing, explicitly ask:

1. Are there any shared expenses?
2. Are there any missing or manually paid transactions?
3. Are there any refunds, transfers or reimbursements requiring clarification?
4. Are there any other financial exceptions this month?

Both the conversational and structured review interfaces must update the same records.

---

## 15. SHARED EXPENSES — MONEY OWED

Support money owed to the user and money the user owes to others.

Allow:

- Equal splits.
- Unequal splits.
- Exact personal shares.
- Percentage splits.
- Multiple participants and payers.
- Partial and full settlements.

Capture the expense, original amount, participants, payer, individual shares, amount already settled, outstanding amount, optional due date and reminder preference.

If the user pays the entire expense, count only their approved personal share as personal spending.

Record the remaining shares owed to the user as receivables.

If another person pays, record the user's personal expense and corresponding payable.

A later settlement must not create a second expense.

Reimbursements must not increase earned income or reduce already-adjusted personal expenses again.

Match payments to outstanding obligations.

Require confirmation for uncertain matches, partial payments and overpayments.

Ensure all shares sum exactly to the total expense after rounding.

Support traceable waivers and write-offs. Do not mark waived amounts as collected.

### Daily collection reminders

For each receivable, ask whether the money has already been collected.

- Fully collected: No reminder.
- Partially collected: Remind about the remaining amount.
- Not collected: Create an active reminder obligation.

Send one consolidated daily Gmail reminder at 12 PM in the configured home timezone.

Include the financial profile, participant, expense description, amount owed, amount collected and remaining balance.

Provide a secure link to Money Owed.

Consolidate profiles sharing the same scheduled delivery time. Explain scheduling when profiles use different timezones.

Continue reminders until collected, paused or waived.

Recheck outstanding balances immediately before dispatch.

Do not automatically contact the people who owe the user money.

Add mobile Web Push notifications as a subsequent enhancement.

---

## 16. BILLS AND GOOGLE CALENDAR

Identify potential recurring obligations from historical transactions.

Examples:

- Credit card repayments.
- Rent.
- Electricity.
- Water.
- Internet.
- Mobile bills.
- Insurance.
- Loans.
- Subscriptions.
- Other recurring payments.

Require user confirmation of the bill name, frequency, amount, payment account and actual due date.

Generate appropriate monthly bill instances.

### Reminder schedule

On the 1st, 2nd and 3rd of every month:

- Remind the user about outstanding bills.
- Use a configurable time, default 12 PM.
- Include unpaid obligations only.
- Stop the monthly checklist reminders when all applicable bills are paid.

After the 3rd:

- Stop daily checklist reminders.
- Retain unpaid status.
- Continue actual due-date alerts where configured.

Identify potential bill payments in imported financial statements and request confirmation where uncertain.

### Calendar integration

Use authorised Google Calendar OAuth.

Create an application-managed MoneyBhai calendar.

Support monthly bill checklist events, individual due dates and optional repayment reminders.

Store event IDs to prevent duplicates.

Update or cancel future events when obligations are settled.

Use minimum permissions.

Allow integration disconnection.

Do not create unauthorised events.

---

## 17. MONTHLY APPROVAL AND MASTER LEDGER

Implement statuses:

- Not started.
- Importing.
- Processing.
- Review required.
- Ready for approval.
- Approved and closed.
- Reopened.

Before approval, confirm:

- Account coverage.
- Material review questions.
- Shared-expense adjustments.
- Housing and utility amounts.
- Currency conversions.
- Duplicate handling.
- Financial reconciliation.

Show a complete itemised preview covering income, expenses, refunds, reimbursements, investments, other money movements, exclusions and totals.

Require explicit monthly approval.

Only approved records enter official historical reports.

Maintain a master financial ledger from the first recorded month until the present.

Preserve original source transactions separately from approved accounting contributions.

The master ledger must include:

- Stable transaction and source IDs.
- Financial profile and account.
- Dates, month and year.
- Original and normalised descriptions.
- Transaction type.
- Category and subcategory.
- Original currency and amount.
- Approved base-currency amounts.
- Income, expense and investment contributions.
- Shared-expense and settlement references.
- Applied rules.
- Classification reasons.
- Review status.
- Approval version.
- Notes and audit timestamps.

Protect closed months against silent modification.

Allow explicit reopening with versioned approval history.

Update the master ledger atomically and prevent duplicate records.

Settlements and bill statuses may change after closure without silently altering historical approved expenses.

---

## 18. FINANCIAL DASHBOARDS AND BI

Provide Monthly, Yearly, custom date range and Lifetime views.

### Key financial metrics

- Income.
- Personal expenses.
- Net savings.
- Savings rate.
- Investment contributions.
- Other money sent and received.
- Outstanding receivables.
- Outstanding payables.
- Unpaid bills.
- Pending review items.
- Transaction count.
- Review coverage.

### Metric definitions

Total Income = Sum of approved income contributions.

Total Expenses = Sum of approved personal expense contributions, including negative merchant refunds.

Net Savings = Total Income minus Total Expenses.

Savings Rate = Net Savings divided by Total Income multiplied by 100, where income is positive.

Investment Contributions = Sum of confirmed unique investment contributions, separately tracked.

Outstanding Receivables = Confirmed amounts owed to the user minus settlements and waivers.

Outstanding Payables = Confirmed amounts owed by the user minus settlements and waivers.

Budget Utilisation = Approved category expenses divided by the applicable budget, where valid.

Review Coverage = Resolved eligible review issues divided by total eligible issues, where valid.

Do not treat net savings as actual bank balance.

Do not estimate net worth without reliable asset and liability balances.

### Required visualisations

- Expense category breakdown.
- Month-by-month stacked category spending.
- Income versus expenses.
- Monthly savings.
- Cumulative savings.
- Investment contribution trends.
- Top merchants.
- Fixed versus variable expenses.
- Month-on-month comparisons.
- Budget versus actual spending when configured.
- Shared-expense balances.
- Recurring payments.

Create a complete historical matrix with months as rows and expense categories as columns.

Include monthly income, expenses, savings, investments and historical totals.

Provide date, profile, account, category, merchant and transaction-type filters.

Enable drill-through from charts and KPIs to underlying transactions.

Clearly distinguish approved and draft financial figures.

Handle zero income, missing data and negative refund totals correctly.

All visualisations must derive from the same financial ledger.

---

## 19. ASK BHAI — FINANCIAL ASSISTANT

Create a conversational interface supporting questions such as:

- How much did I spend this month?
- How much have I spent on food since I started tracking?
- Compare this month's expenses with last month.
- Which expenses are increasing?
- Who owes me money?
- How much money do I owe?
- Have I paid all my bills?
- How much have I invested this year?
- What are my cumulative savings?
- Which transactions require review?

Retrieve only authorised profile-specific records.

Calculate results using validated queries and deterministic functions.

Provide the relevant period and transaction references.

Explain missing or insufficient data.

Support conversational resolution of financial review questions.

Without a generative AI provider, implement supported question intents using a structured financial query engine.

Do not fabricate financial answers or unsupported investment recommendations.

---

## 20. HISTORICAL IMPORT AND EXCEL REPORTING

### Historical import

Support generic transaction workbooks, monthly sheets, income sheets, other movement sheets, summaries and existing master transaction sheets.

Process original Excel files locally.

Provide a mapping and review workflow.

Identify the authoritative transaction-level source.

Do not import aggregate totals as additional transactions.

If only historical aggregates exist, retain them as aggregates without inventing transactions.

Validate imported financial totals.

Never overwrite the uploaded original workbook.

### Consolidated Excel workbook

Generate a downloadable XLSX containing:

1. Summary.
2. Master Data.
3. Income.
4. Other Entries.
5. Outstanding Money.
6. Bills & Obligations.
7. Assumptions & Rules.
8. Individual approved monthly expense sheets.

The Master Data sheet must contain all approved transaction-level financial records from the beginning of tracking through the reporting period.

Summary must show monthly category totals, income, expenses, savings, savings rate, investments and other money movements.

Monthly sheets must contain individual expenses, dates, merchants, accounts, categories, personal shares, refunds, notes and category subtotals.

Use professional formatting, filters and appropriate formulas.

Preserve historical financial records.

Generate reports from the database rather than using Excel as the operational database.

Support monthly exports, consolidated historical exports and CSV exports.

Prevent spreadsheet formula injection.

Validate exported workbooks by reopening them and checking record counts, required sheets and financial totals.

---

## 21. PDF BI REPORT AND SCHEDULED EMAIL

Generate a professional downloadable PDF report with:

- Financial profile and reporting period.
- Income, expenses, savings and investments.
- Category breakdown.
- Historical trends.
- Month-on-month comparisons.
- Budget performance where applicable.
- Outstanding money.
- Unpaid bills.
- Data-grounded insights.
- Data completeness and approval status.

Generate reports from reproducible approved ledger snapshots.

### Scheduled reporting

Allow users to configure a fixed monthly reporting date and time.

Proposed default: Fifth day of every month at 12 PM, reporting on the previous calendar month.

Initially allow dates 1–28.

Send the report only if the relevant month is approved.

If unapproved, skip the report and notify the user about pending approval.

Provide a manual Send Report action following late approval.

Offer:

1. PDF and consolidated Excel attachments.
2. Financial summary with secure authenticated download links.

Require explicit consent for sensitive email attachments.

Generate scheduled reports server-side from approved structured records, without accessing the user's local original statements.

Avoid permanent cloud retention of generated documents unless explicitly authorised.

---

## 22. GMAIL AND BACKGROUND AUTOMATION

Use Gmail API with authorised OAuth and minimum permissions, preferably send-only.

Do not request full mailbox access.

Support daily collection reminders, monthly financial reports, approval reminders and optional bill summaries.

Maintain integration status, consent, authorised recipients, delivery history, failures and disconnection controls.

Encrypt refresh tokens at rest using a server-managed secret.

Never expose credentials to frontend code.

Account for expired or revoked OAuth authorisations.

### Scheduler

Use Supabase Cron and a server-side worker.

Do not depend on browser timers or an open application.

The scheduler must:

- Respect configured IANA home timezones and daylight-saving changes.
- Determine eligible reminders and reports.
- Recheck balances, bill status and approvals before dispatch.
- Prevent duplicate deliveries using idempotency keys.
- Record channel-specific delivery results.
- Use bounded retries.
- Avoid blind retries when delivery status is uncertain.
- Expose missed, failed and disconnected integration states.
- Support a controllable test clock.

Use clearly labelled reminder previews until actual authorised delivery succeeds.

Do not guarantee uninterrupted scheduling or exact delivery times on free infrastructure.

---

## 23. WEB APPLICATION UI AND DESIGN

Create a premium, modern fintech interface inspired by:

- Copilot Money: visual hierarchy and clean financial dashboards.
- Monarch Money: analytics and historical reporting.
- Lunch Money: import and transaction management.

Use these as inspiration, not proprietary branding or exact copies.

Visual style:

- Emerald green.
- Charcoal.
- Warm white.
- Neutral grey.
- Clear typography.
- Consistent spacing.
- Accessible contrast.
- Restrained animations.
- Professional charts.

### Desktop navigation

- Overview.
- Transactions.
- Import Statements.
- Review Centre.
- Insights.
- Money Owed.
- Bills.
- Reports.
- Ask Bhai.
- Settings.

### Mobile browser

Provide a simplified responsive navigation menu.

Ensure readable charts, touch-friendly controls and responsive forms.

### Home dashboard

Show:

- Profile selector.
- Month selector.
- Income.
- Expenses.
- Net savings.
- Investments.
- Import Statements.
- Add Transaction.
- Ask Bhai.
- Outstanding money.
- Pending bills.
- Transactions requiring review.
- Spending breakdown.
- Recent transactions.

Provide onboarding, profile management, categories, financial rules, integration settings, notification preferences, privacy and Data & Storage settings.

Implement loading states, empty states, validation errors, confirmation dialogs and functioning navigation.

Never present unfinished controls as operational features.

---

## 24. DATABASE AND SECURITY

Design a normalised relational schema covering:

- Financial profiles and accounts.
- Income sources.
- Categories and rules.
- Import batches and coverage.
- Normalised source transactions.
- Approved ledger entries.
- Review issues and resolutions.
- Monthly approvals and versions.
- Shared expenses and participants.
- Receivables, payables and settlements.
- Recurring bills and bill instances.
- Budgets and goals.
- Report snapshots.
- Integration connections.
- Reminder preferences, jobs and delivery logs.
- Audit events.

Use appropriate foreign keys, unique constraints, indexes and transactional operations.

Enforce user and profile ownership through Row Level Security and server-side validation.

Before enabling private financial data:

- Verify authentication.
- Verify cross-user and cross-profile isolation.
- Protect privileged database credentials.
- Validate API inputs.
- Protect uploaded documents and local drafts.
- Verify that original documents are not unintentionally uploaded.
- Prevent sensitive information appearing in logs.
- Prevent public caching of private data.
- Restrict scheduler endpoints.
- Provide profile and account deletion.
- Provide financial data export.
- Maintain secure environment configuration.

Create an `.env.example` containing placeholders only.

Never commit actual secrets.

Do not claim end-to-end encryption unless implemented and verified.

Explain free-tier availability and backup limitations.

---

## 25. MODULAR FINANCIAL WORKFLOWS

Implement reusable application modules for:

- Financial onboarding.
- Category recommendations.
- Statement extraction.
- Financial data validation.
- Transaction normalisation.
- Transaction classification.
- Duplicate detection.
- Exception resolution.
- Shared-expense management.
- Reimbursement matching.
- Recurring bill detection.
- Monthly reconciliation.
- Financial metric calculation.
- Cloud synchronisation.
- Excel report generation.
- PDF report generation.
- Financial reminder scheduling.
- Gmail delivery.
- Calendar synchronisation.
- Ask Bhai.

Define structured inputs, outputs, validation, errors and tests for every workflow.

Document which components use deterministic code, ML, optional AI and human approval.

The application must operate independently after deployment. Do not make runtime workflows dependent on an open Claude Code session.

---

## 26. ADDITIONAL PRODUCT FEATURES

After the core application is stable, implement:

- Monthly category budgets.
- Budget alerts.
- Savings goals.
- Recurring subscription detection.
- Subscription price-change detection.
- Unusual spending alerts.
- Potential duplicate-charge detection.
- Historical spending insights.
- Advanced learned classification.
- Optional safe generative AI.

Retain the following for a subsequent release:

- Installable PWA.
- Mobile Web Push notifications.
- Native mobile packaging if needed.
- Advanced offline synchronisation.
- Optional local folder integration.
- Password-encrypted backup and restore.

Encrypted backups must exclude OAuth tokens, API keys and authentication secrets and support safe, duplicate-aware restoration.

Do not remove these requirements from the product roadmap simply because they are not part of the initial web application.

---

## 27. MANDATORY FINANCIAL ACCEPTANCE TEST

Use a synthetic test fixture containing:

| Transaction | Amount |
|---|---:|
| Salary | $3,000 |
| Shared restaurant payment | $180 |
| Approved personal restaurant share | $60 |
| Expected reimbursement | $120 |
| Reimbursement already received | $60 |
| Groceries | $80 |
| Grocery refund | $20 |
| Confirmed rent | $1,000 |
| Investment transfer | $400 |
| Credit card repayment | $500 |

Expected results:

- Food: $60.
- Household: $60.
- Rent: $1,000.
- Total personal expenses: $1,120.
- Income: $3,000.
- Net savings: $1,880.
- Savings rate: approximately 62.67%.
- Investment contributions: $400.
- Outstanding receivables: $60.
- Credit card repayment creates no additional spending.
- Reimbursement creates no additional income.
- Reimbursement does not reduce personal expenses again.

Reimporting the same statement must not change these figures.

Every dashboard and report must reconcile to the same expected results.

### Additional tests

Verify:

- Duplicate imports are prevented.
- Legitimate identical purchases are retained.
- Missing source coverage is detected.
- Unresolved material questions block approval.
- Unknown currency conversions are flagged.
- One-time corrections do not become permanent rules automatically.
- Split amounts reconcile exactly after rounding.
- Partial settlements reduce outstanding balances.
- Full settlements stop reminder eligibility.
- Payable settlements are not counted twice.
- Closed months retain approval history.
- Historical imports do not duplicate financial data.
- Dashboard, Excel and PDF totals agree.
- Paid bills disappear from pending reminders.
- Daily bill checklist reminders stop after the third day.
- Due-date alerts remain active.
- Unapproved months do not send reports.
- Repeated scheduler runs do not duplicate deliveries.
- Demo mode cannot send real emails or Calendar events.
- Different users cannot access each other's data.
- Financial profiles remain separate.
- Original private statements are not uploaded by default.
- Secrets do not appear in client bundles or GitHub.
- Invalid documents fail gracefully.
- Mobile browser workflows remain usable.

---

## 28. SIMPLIFIED DEVELOPMENT ROADMAP

### Phase 1 — Web application and financial reconciliation

Establish the application foundation and implement:

- Responsive application shell.
- Synthetic demonstration mode.
- Local CSV import.
- Manual transaction entry.
- Column mapping.
- Financial account and category configuration.
- Normalisation.
- Financial accounting rules.
- Duplicate detection.
- Income and expense classification.
- Refunds and transfers.
- Shared-expense calculation.
- Structured review queue.
- Monthly approval.
- Approved financial ledger.
- Financial acceptance tests.

Use local demonstration state.

Do not require Supabase, Vercel, Google Cloud or external AI configuration.

Keep the initial interface clean and functional.

### Phase 2 — Financial intelligence and reporting

Implement:

- Monthly and lifetime dashboards.
- Financial KPI calculations.
- Category breakdowns.
- Historical category matrix.
- Transaction filters and drill-through.
- Money Owed and settlement tracking.
- Consolidated Excel export.
- PDF BI reports.
- Historical Excel import.
- Local PDF extraction and OCR where feasible.
- Structured Ask Bhai functionality.

Validate reports against the approved ledger.

Establish a complete demonstration workflow.

When Phases 1 and 2 are stable, prepare an early public synthetic-data deployment if feasible.

### Phase 3 — Private database and automation

Implement:

- Supabase Free setup.
- Secure authentication.
- Multiple financial profiles.
- Cloud financial persistence.
- Cross-device synchronisation.
- Row Level Security.
- Private data isolation.
- Bill payment checklists.
- Reminder eligibility and scheduling.
- Gmail integration.
- Google Calendar integration.
- Scheduled monthly reporting.
- Authorised live integration tests.

Complete outstanding document-format support as feasible.

Do not permit real financial records until security controls have been verified.

If an integration is blocked, keep the core application working and document the blocker.

### Phase 4 — Redesign, test and publish

- Review competitor design references.
- Improve the existing interface without breaking business logic.
- Verify desktop and mobile browser layouts.
- Run financial regression tests.
- Run security tests.
- Run linting and type checks.
- Verify the production build.
- Prepare GitHub pull requests.
- Configure Vercel Hobby.
- Deploy the application.
- Verify the public demonstration URL.
- Prepare a demonstration script under five minutes.
- Document completed and pending features.

---

## 29. HACKATHON PRIORITISATION

Submission deadline: Monday, November 30, 2026, at 10 AM IST.

Prioritise a complete working demonstration over implementing every advanced feature.

### Essential

- Responsive MoneyBhai website.
- Statement import.
- Accurate financial reconciliation.
- Personalised categories.
- Human review.
- Shared expense calculation.
- Monthly approval.
- Monthly and lifetime dashboards.
- Master Data and Excel export.
- Outstanding money tracking.
- Published demonstration URL.

### Next priority

- Authentication and profiles.
- Historical workbook import.
- PDF and OCR.
- Bill payment checklist.
- Ask Bhai.
- Gmail and Calendar.
- Scheduled reports.
- Cloud synchronisation.

### Subsequent enhancements

- Advanced AI.
- Budgets and goals.
- Advanced anomaly detection.
- PWA installation.
- Mobile push notifications.
- Offline synchronisation.
- Encrypted backup and restore.

Do not misrepresent unfinished features as complete.

If the deadline approaches, stop adding features and prioritise a verified deployment and demonstration.

---

## 30. DEVELOPMENT PROTOCOL AND DOCUMENTATION

Create and maintain:

- CLAUDE.md — persistent project instructions and constraints.
- README.md — project overview and setup.
- docs/PRODUCT_SPEC.md — complete requirements.
- docs/ARCHITECTURE.md — technical architecture.
- docs/FINANCIAL_RULES.md — financial accounting rules.
- docs/DATABASE_SCHEMA.md — database design.
- docs/BUILD_PLAN.md — milestone tracker.
- docs/TEST_PLAN.md — acceptance tests.
- docs/DATA_STORAGE.md — hybrid storage and privacy.
- docs/INTEGRATIONS.md — integration configuration.
- docs/DEPLOYMENT.md — deployment instructions.

Keep documentation concise but complete.

Work one phase at a time.

For each phase:

1. Inspect the existing implementation.
2. Plan the changes.
3. Implement working functionality.
4. Run relevant tests.
5. Fix material issues.
6. Verify regression tests.
7. Update documentation.
8. Commit and push verified work.
9. Create a pull request.
10. Report actual results.

When fixing bugs, identify the root cause, fix one issue at a time and preserve unrelated functionality.

At the end of every milestone, report:

- Implemented features.
- Actual test results.
- Files changed.
- Known limitations.
- Screenshots where available.
- Manual verification instructions.
- GitHub branch and pull request link.
- Required next actions.

Do not ask me to paste credentials into chat.

Do not activate paid services or perform destructive changes.

---

## 31. IMMEDIATE TASK — START PHASE 1

You have already verified your cloud environment and GitHub connectivity.

I authorise you to begin MoneyBhai development.

Do not spend an entire development phase only preparing documentation.

Start by:

1. Inspecting the existing repository.
2. Saving this specification in docs/PRODUCT_SPEC.md.
3. Creating CLAUDE.md and concise supporting project documentation.
4. Initialising the Next.js, React and TypeScript application.
5. Establishing a clean responsive application shell.
6. Creating realistic synthetic financial fixtures.
7. Implementing Phase 1's functional financial reconciliation engine.
8. Implementing the mandatory financial acceptance-test fixture.
9. Building a working workflow from CSV import through financial review and monthly approval.
10. Verifying financial totals through automated tests.
11. Running linting, TypeScript checks, automated tests and a production build.
12. Verifying the application in Chromium.
13. Committing and pushing verified work to your assigned GitHub branch.
14. Creating a pull request.

Do not configure Supabase, Vercel, Gmail, Calendar or external AI providers during this initial phase.

Do not require me to create additional accounts yet.

Do not use private financial information.

Do not activate paid services.

Do not merge into main.

Prioritise an actual working financial workflow rather than excessive documentation or visual polish.

If Phase 1 contains a blocker, complete and preserve the working subset, explain the blocker and provide a focused next action.

At the end, provide a Phase 1 completion report, actual test results, screenshots where possible, GitHub branch, pull request link and simple instructions for me.

Stop after Phase 1. Do not automatically proceed to Phase 2.
