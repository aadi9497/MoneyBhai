# Release scope — MoneyBhai 2.0

**Authoritative for implementation priorities.** It supersedes the v1.0
hackathon scope, which is summarised at the end for history.
[PRODUCT_SPEC.md](PRODUCT_SPEC.md) (Master Prompt v4.0) remains authoritative
for financial business rules. All existing accounting rules and acceptance
tests must be preserved. The implementation baseline is the Phase 0 audit:
[V2_PHASE0_AUDIT.md](V2_PHASE0_AUDIT.md), accepted by the owner on 2026-11-30.

## Vision

MoneyBhai 2.0 turns the existing application into a personalised AI
financial intelligence assistant. It enhances the existing app; it is not a
rebuild. The app must replicate an LLM-assisted monthly expense workflow:
- understand unfamiliar statements and debit/credit conventions;
- classify semantically, across countries and languages;
- learn each user's preferences;
- ask clarification questions and understand natural-language instructions;
- reconcile, and generate accurate reports.

Intelligence must not rely solely on hard-coded merchant dictionaries, bank
mappings or account numbers.

**Division of labour:**
- The model proposes, and the user decides.
- Deterministic code calculates.
- Only an approved preview becomes official.

## Owner decisions (2026-11-30)

1. **Provider:** Gemini first, through the existing adapter. Keep the
   provider-independent interface. Add other adapters (OpenAI, Anthropic, …)
   only after one live integration is verified.
2. **Model:** `gemini-3.1-flash-lite` is the initial candidate. The model is
   always configurable (`GEMINI_MODEL`), never hard-coded.
3. **Paid API:** approved when necessary for privacy, availability or quality.
   - The policy stays free-first where eligible.
   - Hard limit: **USD 5 per profile per year**, with normal costs as low as
     possible.
   - **No paid calls** until billing authorisation and budget controls are
     configured.
4. **Credentials:**
   - The owner configures keys through secure credential interfaces only:
     Vercel environment variables, and the cloud environment's secret settings.
   - Secrets are never pasted into conversations or committed.
5. **Backend:** Supabase is the preferred candidate for authentication,
   database, authorisation, budget tracking and encrypted sync. Its
   suitability must be confirmed before implementation (Phase 1C).
6. **Encryption:**
   - Client-side, using established, reviewed implementations, with a user
     passphrase and a printable recovery key.
   - The server never holds the keys needed to decrypt private records.
   - No custom cryptography.
7. **Consent:**
   - Revocable and per profile, with transparent disclosure and a
     privacy-safe record of the processing performed.
   - Sanitised merchant descriptions and transaction amounts may be sent only
     when necessary, and only when the selected provider's terms permit it.
8. **Audience:** real personal financial processing is limited to the owner
   and invited, authorised users. Public registration comes only after
   security, privacy, accuracy and budget controls are tested.
9. **Project rules:** CLAUDE.md and this file reflect 2.0. Engineering
   standards and compatible safeguards are preserved.
10. **Branch:** `claude/tender-bell-skt25j`, based on `main` @ `56503b7`.
    History is never rewritten.

## Phases (each needs the owner's review and approval before the next starts)

| Phase | Content | Status |
|---|---|---|
| 0 | Repository audit and implementation plan | ✅ Accepted |
| 1A | Verified runtime LLM connectivity: repaired Gemini adapter, distinct failure classes, protected "Test AI connection" in Settings, a real-call connection test on synthetic data | ✅ **Complete and approved.** PR #8 merged (`0440081`). Production live AI verified: `gemini-3.1-flash-lite`, 8/8, 1,115 ms, 461/325 tokens |
| 1B.1 | Intelligent statement structure identification and normalisation (approved synthetic uploads only) | ✅ **Complete and accepted.** PR #9 merged (`1ca7ba3`); production verified with the Spanish fixture (5/5 columns, 3 confirmations, 6/6 transactions) |
| 1B.2 | Intelligent transaction classification and clarification (approved synthetic transactions and synthetic profile contexts only) | ✅ **Complete; Package A production-accepted and closed (2026-12-01).** PR #10 merged (`9f12847`); production verified by the owner (including the personal-profile security smoke test) (live Gemini 8/8; Spanish benchmark classified; refund and repayment confirmed individually; month unapproved) ([TRANSACTION_INTELLIGENCE.md](TRANSACTION_INTELLIGENCE.md)) |
| 1C | **Package B** — secure personal-profile intelligence: invited-user authentication, independent profile authorisation, local sanitisation with personal-name detection, provider eligibility, revocable consent, a durable USD 5/profile/year budget with atomic reservation, secure personal statement understanding and classification, and client-side encrypted sync with recovery. **Acceptance requires** personal-name detection and comprehensive sanitisation of every model-bound field, a user-visible payload preview, revocable per-profile consent, the durable budget, and encryption that the server cannot decrypt | 🟡 Offline foundations built and tested on `claude/package-b-secure-intelligence`; activation by gates G1–G5 after owner setup ([PACKAGE_B_PLAN.md](PACKAGE_B_PLAN.md)) |
| 2–8 | Private-data AI across the workflow, backend and encrypted sync, five-page navigation and Copilot, conversational corrections, analytics/budgets/exports, custom workbook updates, hardening — as planned in [V2_PHASE0_AUDIT.md](V2_PHASE0_AUDIT.md) §11, re-sequenced around 1A–1C | ⬜ Not started |

## Functional scope (2.0 target)

- **Onboarding and profiles:** fresh-user and historical-workbook onboarding; multiple independently managed profiles.
- **Discovery:** propose accounts, recurring expenses, categories and rules. The user confirms before any permanent rule or consequential accounting assumption is adopted.
- **Tracking:**
  - continuous tracking and monthly reconciliation;
  - unfamiliar statement formats and unseen merchants, across countries and languages;
  - original amounts, currencies and provenance preserved;
  - multi-currency consolidation with verified or user-provided rates only.
- **Accounting rules:**
  - customisable transaction types, accounting rules, categories and optional subcategories;
  - refunds, transfers, card repayments, income, rewards, cash, investments, loans, reimbursements and external movements;
  - personal shares only as the user instructs.
- **Conversation:** conversational clarifications and natural-language corrections.
- **Approval:**
  - an itemised preview and explicit approval;
  - approved months are locked unless explicitly reopened;
  - one-off corrections are never promoted to permanent rules automatically.
- **Reports:** standard Excel, supported custom historical-workbook updates, PDF and CSV.
- **Analytics:** BI analytics, category budgets, drill-downs and user-approved AI budget suggestions.
- **Navigation (target):**
  - five pages: Overview · Upload & Process · Transactions · Monthly Expenses · Accounts & Settings;
  - a context-aware MoneyBhai AI Copilot on every page;
  - existing working components are reused.
  - Until its phase, the current tabs stay (Overview, Monthly Reconciliation, All Transactions, Rulebook, Settings).

## Runtime AI requirements

- **Capabilities:**
  - statement schema identification;
  - semantic and multilingual classification;
  - profile-specific memory retrieval;
  - clarification questions;
  - natural-language instructions;
  - validated tool calling;
  - insights and personalised rule suggestions.
- **Routing:** provider-independent, free-first routing, with a low-cost paid fallback when justified and approved.
- **Honest labelling:** mock results, cached examples and deterministic output are never presented as live AI.

## Privacy and security requirements

- **Local-first,** with encrypted cross-device sync (Phase 1C or later). Original statements stay local by default; optional encrypted cloud backup only with explicit consent.
- **Never sent to an external LLM:**
  - raw statements, identity information, personal counterparty names;
  - account or card numbers;
  - credentials, PINs, CVVs, OTPs or government IDs;
  - unnecessary sensitive identifiers.
  Payloads are sanitised and minimised first.
- **Keys and logs:**
  - API keys stay server-side;
  - sensitive prompts, private instructions and financial documents are never logged.
- **Abuse defences:**
  - prevent prompt injection, unauthorised tool execution and cross-profile leakage;
  - per-profile memory, with backend authorisation.
- **Explicit confirmation** for permanent rule changes, destructive actions, external sharing and final financial approval. The LLM never initiates financial transactions.

## Financial accuracy requirements

- **Deterministic maths:** all calculations and reconciliation are deterministic and use integer minor units.
- **AI never** fabricates transactions, modifies source amounts, silently discards records, invents exchange rates, assumes splits or duplicates activity.
- **Corrections are separate:**
  - original transactions are immutable;
  - corrections and personal-share adjustments are stored separately;
  - proposed AI assumptions are distinguished from confirmed records.
- **Before finalisation,** unresolved material ambiguities must be clarified.
- **Consistency:** dashboards and exports reconcile with the approved ledger.

## Excluded from 2.0

Splitwise-style settlements and outstanding balances · purchase receipt
scanning · automatic bank connections · automatic e-mail receipt collection ·
investment portfolio management · unrelated features that increase scope
without supporting the core product. Money Owed and a standalone Bills &
Obligations feature remain permanently out of scope.

## History — v1.0 (hackathon) scope, delivered

The v1.0 hackathon release delivered:
- a responsive local-only app;
- CSV/XLSX/text-PDF import;
- historical workbook migration;
- deterministic classification;
- monthly approval;
- dashboards, Excel and PDF reports;
- IndexedDB persistence with backup and restore;
- synthetic demo data;
- an optional server-side runtime AI layer restricted to the synthetic demo.

Its phases 1–3 were completed. Phase 4 (deployment) went live from `main` without a verified live model (see the Phase 0 audit).
