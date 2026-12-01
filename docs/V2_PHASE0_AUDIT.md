# MoneyBhai 2.0 — Phase 0: Repository Audit and Implementation Plan

_Audit date: 2026-11-30 · audited revision: `main` @ `56503b7` (PR #7 merged 2026-11-29) · Phase 0 only — no features changed, nothing deployed, nothing pushed._

Legend: **[V]** verified in this audit (command run or code read) · **[D]** stated in repository docs, not re-verified · **[U]** unverified / could not be verified from this environment · **[A]** assumption.

---

## 0. Audit method and environment limits

| Check | Result |
|---|---|
| Branch state | **[V]** The session branch `claude/tender-bell-skt25j` was 13 commits behind `main`. The runtime-AI work (PRs #3–#7) exists only on `main`. The local branch was fast-forwarded to `origin/main` for the audit. It was **not pushed**. |
| PR history | **[V]** PRs #1–#7 are all merged into `main`. The last one, #7 (historical migration), merged 2026-11-29T17:19Z. There are no open PRs. |
| CI on `main` | **[V]** The GitHub check `verify` (lint, typecheck, unit, build, e2e) succeeded on `56503b7`. |
| Vercel | **[V]** GitHub commit status: "Vercel — Deployment has completed" for `56503b7` at 2026-11-29T17:21Z (project `money-bhai`). **[A]** This is the production deployment behind `money-bhai.vercel.app`. |
| Production runtime probe | **[U]** `money-bhai.vercel.app` is not reachable from this cloud session: the egress proxy refused the host, and WebFetch could not resolve it. The production environment variables and the live `/api/ai` status **could not be verified**. |
| Local verification (this audit) | **[V]** `npm ci` ✓ · lint ✓ · typecheck ✓ · Vitest **281/281** ✓ · `next build` ✓ (all pages static; `/api/ai` **dynamic ƒ**) · Playwright **42/42** ✓ (desktop + Pixel 7). |
| Secrets | No secret values were read or printed. `.env*` files are absent from the repo **[V]**. |

---

## 1. Existing architecture and technology stack [V]

- **Framework:** Next.js 16.4.6 App Router (`cacheComponents`, `partialPrefetching`), React 19.3, TypeScript 5, Tailwind v4, zod 4.
- **Files:** `papaparse` (CSV), `exceljs` (XLSX in/out), `jspdf` + `jspdf-autotable` (PDF reports). Text PDFs are read locally (`src/lib/files/pdf.ts`). There is no OCR.
- **Tests:** Vitest + Testing Library (unit and acceptance), Playwright 1.63.0 (e2e on desktop and mobile Chromium).
- **Runtime model:** a client-side SPA. Every page is prerendered as static HTML. State is held in the browser (IndexedDB via `src/lib/store/local-store.ts`, with a memory fallback). The **only server code** is `POST/GET /api/ai` (Node runtime, `maxDuration = 60`).
- **Engine layering:**
  1. `src/lib/money.ts`: integer minor units and decimal strings.
  2. `src/lib/finance/*`: pure engine over `ProfileState`. It covers parsing, column detection, classification precedence, reconciliation, shared/personal amounts and audited actions.
  3. `src/lib/reconciliation/*`: the "skill library". `Workspace`, extraction with provenance, decisions, review gates, the itemised preview, hash-bound approval, revisions, history and the consolidated workbook.
  4. `src/lib/app/*`: profiles and app state, the overview model, the insights context, the migration wizard and demo ledger rebuilds.
  5. `src/lib/ai/*`: provider interface, operations, runtime, privacy, and result labelling.
  6. `src/components/*`: screens call the library through `FinanceProvider` (`useFinance().decide/update`).
- **No backend services:** no database, no auth, no sync, no server-side persistence.

## 2. Repository structure and key files [V]

```
.claude/skills/moneybhai-financial-reconciliation/   Claude Code skill (methodology, schemas, edge cases)
src/app/(app)/{page,reconcile,transactions,rulebook,settings,start,migrate}/page.tsx
src/app/api/ai/route.ts                             only server endpoint
src/lib/ai/        config.ts providers.ts runtime.ts operations.ts assist.ts privacy.ts remote.ts result.ts demo*.ts types.ts
src/lib/finance/   csv.ts columns.ts normalise.ts classify.ts reconcile.ts shared.ts actions.ts analytics.ts workbook.ts types.ts
src/lib/reconciliation/ workspace extraction decisions review approval history housing blockers outputs workbook schemas
src/lib/app/       state.ts overview.ts insights-context.ts migration.ts demo-ledger.ts line-reader.ts
src/lib/reports/   model.ts pdf.ts        src/lib/files/ xlsx.ts pdf.ts      src/lib/store/local-store.ts
src/components/    screens/* reconcile/* finance/* shell/* ui/* providers/finance-provider.tsx
scripts/           moneybhai-skill.ts (CLI) ai-live-check.ts generate-*.ts
tests/ (25 files)  e2e/ (11 specs)    fixtures/ (synthetic + real-world *layouts* with fictional data)
docs/              RELEASE_SCOPE, PROJECT_STATUS, PRODUCT_SPEC (1,614 lines), RUNTIME_AI, RECONCILIATION_SKILL, …
```

Current navigation (`src/lib/navigation.ts`) has five tabs: Overview · Monthly Reconciliation · All Transactions · Rulebook · Settings. Two more routes sit outside the tabs: `/start` (onboarding) and `/migrate` (historical workbook wizard).

## 3. Functionality inventory

### Working (verified by tests run in this audit, or by code)
- Multiple local profiles, onboarding, and an isolated synthetic demo profile. Backup and restore with validation.
- Statement import: CSV, XLSX, text PDF, TXT and pasted rows; several files at once. Deterministic column-role detection over many layouts (`fixtures/real-world-layouts`: semicolon/German, UK paid in/out, DR/CR, US ambiguous dates, reordered columns). The user confirms the date format, the sign convention and the posting-date choice.
- Provenance: file fingerprint, row/page reference and extraction method. Duplicate and overlap detection.
- Classification precedence: user corrections → rules → policies → learned history → generic keywords. One-off vs month vs permanent scope, with confirmation.
- Refunds, transfers, card repayments, income, investments, cash withdrawals and fees. Personal-share amounts are stored only as the user's exact stated amount.
- Monthly gates: sources and coverage → mandatory questions → transaction questions → itemised preview with 17 checks → hash-bound approval → versioned revisions. Approved months are read-only.
- Overview: KPIs, charts, matrix, comparison and calculated insights from the approved ledger only. Standard Excel workbook and PDF report.
- Historical Excel workbook migration wizard (map sheets, columns, categories; dry run; batch approval; rules from patterns).
- Categories with subcategories (`parentId`), rename, merge and archive. Structured rule builder.
- AI runtime layer: typed operations, zod plus engine validation, one repair attempt, honest `live/cached/fallback/unavailable` labelling. Tested with a scripted double and fake HTTP only.

### Partially working
- **Runtime AI:** the code exists but has never succeeded against a live model (§4). It is reachable only for the synthetic demo.
- **Multi-currency:** original currency is preserved. Foreign-currency rows trigger a question asking for the amount actually charged ("no exchange rate is ever assumed"). There is no consolidation using a verified or user-provided rate table.
- **Profile memory:** deterministic only (learned merchant → category from approved months, rules, corrections). No AI retrieval.
- **Transaction types:** a fixed enum (`TRANSACTION_TYPES`). They cannot be customised.
- **Drill-downs:** filters (period, account, category) exist. There is no click-through drill-down from charts to ledger rows **[A — from code reading, not UI-tested]**.
- **Natural-language rules:** "rules in your own words" are stored as guidance only. AI rule interpretation is limited to the demo's sample sentence.

### Missing
- A runtime LLM path for real (non-synthetic) user data. A context-aware Copilot on every page. Conversational clarifications and NL corrections. Validated tool calling.
- AI statement schema identification, semantic and multilingual classification, and personalised rule suggestions for private profiles.
- Category budgets, AI budget suggestions, CSV export, and write-back into custom historical workbooks.
- Authentication, backend authorisation, encrypted cross-device sync, optional encrypted cloud backup.
- A per-profile AI budget ledger (USD 5/year) and durable rate limits. The current ones are in-memory per serverless instance.
- A Content-Security-Policy. Only baseline headers are set.
- The new five-page navigation (Overview · Upload & Process · Transactions · Monthly Expenses · Accounts & Settings).

### Unverified
- Production environment variables and the live `/api/ai` status (host unreachable from here).
- Whether `gemini-2.5-flash-lite` (the default model) is still served. Google rejected the test key before resolving the model, so the test didn't establish it either way.
- Production UI parity with `main` (only the Vercel "success" status was observed).

## 4. Root-cause analysis: why runtime LLM integration was never successfully invoked

There are several independent blockers. **Any one of them is enough to prevent a live call for a real user.**

| # | Finding | Evidence | Status |
|---|---|---|---|
| R1 | **No valid credential was ever configured.** PROJECT_STATUS records that the OpenAI key check returned 401 and that Gemini was never configured. | `docs/PROJECT_STATUS.md` "Live AI status: not verified". In this audit, the OpenAI credential attached to this cloud environment again returned **`401 invalid_api_key`** from `api.openai.com/v1/models`. | [V] for this environment; [U] for Vercel |
| R2 | **There is no OpenAI adapter.** Only `gemini` is recognised (`config.ts`: any other provider value → `"none"`), and only `GEMINI_API_KEY` is read. A valid OpenAI key would be ignored. | `src/lib/ai/config.ts`, `providers.ts` | [V] |
| R3 | **Live AI is double-gated by an owner access code.** The server needs `MONEYBHAI_AI_ACCESS_CODE`. The browser must send the same code, entered in Settings and held **in memory only**, so it is lost on every reload. Without it the server silently uses `ManualProvider` and replies `access_code_required`. | `route.ts` `authorised()`. Reproduced locally: no code → `status: fallback, provider: manual`. | [V] |
| R4 | **The UI calls AI only for the synthetic demo profile.** Every "Ask AI" button is rendered under `demo && ai?.configured`. Personal profiles have **no code path** to `/api/ai`. | `reconcile/documents.tsx`, `reconcile/stages.tsx`, `screens/overview.tsx`, `screens/rulebook.tsx` | [V] |
| R5 | **Even in the demo, the user's own data is never sent.** For `approved_synthetic` origin, `RemoteAiRunner` posts only `{operation, datasetId}`. The server runs the operation on its **own hard-coded synthetic CSV**. For "Ask AI to map columns", the reply is computed from the server's file and then applied to whatever document the user uploaded, so it can be wrong for any other file. | `src/lib/ai/remote.ts`, `src/lib/ai/demo.ts` | [V] |
| R6 | **Server policy defaults to demo mode.** `kind:"user"` requests are refused unless `MONEYBHAI_AI_MODE=private` **and** `MONEYBHAI_AI_PRIVATE_DATA_ALLOWED=true` **and** per-request consent are all present. No UI ever sends `kind:"user"`. | `src/lib/ai/privacy.ts` | [V] |
| R7 | **An invalid Gemini key is misreported.** Google answers `400 INVALID_ARGUMENT / API_KEY_INVALID`. `parseGemini` maps only 401/403 to `auth_error`, so this becomes `api_error`, and the UI says "the AI service could not be reached". That hides the real cause (a bad key). | Reproduced locally with a dummy key: `{"code":"api_error","message":"The AI provider returned 400 (INVALID_ARGUMENT)."}` | [V] |
| R8 | **The intelligence previously observed came from Claude Code, not the app.** RELEASE_SCOPE: "Claude Code's own reasoning interprets documents during testing". The skill (`.claude/skills/…`) runs inside Claude Code sessions, so the two live acceptance reconciliations were LLM-assisted by Claude Code acting as the model. | `docs/RELEASE_SCOPE.md`, `docs/RECONCILIATION_SKILL.md` | [D] |
| R9 | **The model is not verified.** The default `gemini-2.5-flash-lite` cannot be confirmed as currently served. There is no startup or health probe. | Rejected at key check before model resolution | [U] |

**What already works correctly in the AI layer [V]:**
- The server runtime exists in the build (`/api/ai` is dynamic).
- Same-origin check, size and IP limits.
- Structured replies are zod-validated, then engine-validated (ids exist, lines match the original text, no digits in insights), with one repair attempt.
- Validated results are applied to state only through gated engine functions (`applyAiClassification`, `applyAiQuestions`). Rule proposals need user confirmation.
- Fallbacks are labelled "Local rules / manual fallback" and are never shown as AI. Errors are distinguishable via fixed reason codes, except R7.

**Deployment-related causes [A/U]:**
- Vercel environment-variable changes apply only after a redeploy. If keys were added after the 2026-11-29 deployment, production still runs without them.
- `GET /api/ai` is fetched once per page load.
- In-memory cache and limits are per serverless instance. They are not a durable quota.

**Conclusion:** the integration was designed as a quota-protected, synthetic-only demonstration. With no valid key, no OpenAI adapter, an ephemeral access code, demo-only UI gating and server-held datasets, a real user's statement has never been able to reach a model. A live model call has never been observed end-to-end.

## 5. Gap analysis against MoneyBhai 2.0

| Requirement | Today | Gap |
|---|---|---|
| Fresh + historical-workbook onboarding | ✅ both | AI-assisted discovery of accounts, recurring items, categories and rules from the uploaded data (proposals to confirm) |
| Multiple independent profiles | ✅ local | Auth-scoped, synced, server-authorised profiles |
| Propose accounts/recurring/categories/rules, confirm first | Partial (deterministic pattern rules in migration) | AI proposals + recurring-expense detection + confirmation UX |
| Continuous tracking + monthly reconciliation | ✅ | — |
| Unfamiliar formats, unseen merchants, multilingual | Deterministic heuristics only | Runtime AI schema identification + semantic, multilingual classification for private data |
| Preserve original amounts, currency, provenance | ✅ | — |
| Multi-currency consolidation (verified/user rates) | Partial (asks for charged amount) | Rate table with source/provenance; consolidation in the engine |
| Custom transaction types + accounting rules | Rules ✅, types fixed | Custom types mapped onto engine semantics |
| Categories + optional subcategories | ✅ | — |
| Refunds, transfers, repayments, income, rewards, cash, investments, loans, reimbursements | Mostly ✅ | Verify loans, rewards and reimbursement handling against the spec **[U]** |
| Personal share only by instruction | ✅ | NL instruction path via Copilot |
| Conversational clarifications + NL corrections | ❌ | Copilot + tool calling + confirmation |
| Itemised preview + explicit approval | ✅ | — |
| Lock approved months; reopen explicitly | ✅ | — |
| One-off corrections not auto-promoted to rules | ✅ (scope this/month/permanent) | Keep under Copilot |
| Standard Excel, custom workbook updates, PDF, CSV | Excel ✅, PDF ✅ | CSV export; custom workbook write-back |
| BI analytics, budgets, drill-downs, AI budget suggestions | Analytics ✅ | Budgets, drill-down, AI suggestions |
| Five-page navigation + Copilot everywhere | Different 5 tabs | Restructure + Copilot shell |
| Genuine runtime LLM (9 capabilities) | 7 operations, demo-only, never live | §4 fixes + Copilot, memory retrieval, tool calling |
| Provider-independent, free-first, paid fallback, USD 5/yr/profile | Interface ✅, Gemini only, no budget | OpenAI-compatible adapter, router, durable budget ledger |
| Local-first + encrypted sync + optional encrypted backup | Local only | Auth + E2E-encrypted sync |
| Sanitise/minimise payloads | Partial (digits ≥5 masked, e-mails removed) | Names, IBAN/UPI/VPA, IDs, card PAN/CVV/OTP patterns, counterparty person names; payload audit tests |
| Server-side keys, no sensitive logging | ✅ keys server-side; route logs nothing | Keep; add log-redaction tests |
| Prompt-injection + tool-execution + cross-profile defences | Partial (untrusted wrappers; per-profile cache keys) | Tool allow-list, server authz per profile, confirmation tokens |

## 6. Retain without modification

- `src/lib/money.ts` and its tests.
- `src/lib/finance/*` engine (pure; precedence, reconciliation, actions). Only additive changes for FX/budgets later.
- `src/lib/reconciliation/*`: gates, preview, hash-bound approval, revisions, history, workbook.
- Deterministic parsing (`csv.ts`, `columns.ts`, `normalise.ts`) as the first layer; AI supplements, never replaces.
- `src/lib/ai/operations.ts` validators, `runtime.ts` envelope/repair loop, `result.ts` labelling and `assist.ts` workflow gates (`AI_ALLOWED`, `workflowState`).
- Migration wizard, reports model, PDF and Excel builders.
- All tests and fixtures, including the mandatory acceptance tests.

## 7. Repair, extend or replace

| Component | Action |
|---|---|
| `ai/providers.ts` | **Repair:** map `API_KEY_INVALID`/`PERMISSION_DENIED`/model `NOT_FOUND` to distinct codes (`auth_error`, `model_unavailable`). **Extend:** OpenAI-compatible adapter (OpenAI, and optionally Groq, OpenRouter or Mistral via base URL). Optional Anthropic adapter. |
| `ai/config.ts` | **Extend:** multiple providers, an ordered route, per-provider model, and a price table for cost metering. |
| `api/ai/route.ts` | **Extend:** health/probe action; token-usage reporting. **Replace (Phase 3):** the access code with authenticated, profile-authorised requests and a durable budget check. |
| `ai/privacy.ts` | **Extend:** a stronger sanitiser plus a payload inspector the user can see ("what will be sent"). |
| `ai/remote.ts` + UI gating (`demo && ai.configured`) | **Repair:** allow personal profiles to send minimised `kind:"user"` input with consent. |
| `ai/demo*.ts` | **Retain** for the public demo only. Do not use for private flows. |
| `finance-provider.tsx` AI status | **Extend:** per-provider status, budget remaining, last error reason. |
| `navigation.ts` + screens | **Restructure** into the five 2.0 pages. Reuse the existing components. |
| In-memory rate limit/cache | **Replace** with a durable store (Phase 3). |
| `store/local-store.ts` | **Extend** behind the same interface: an encrypted sync adapter. |
| Governance docs (`CLAUDE.md`, `RELEASE_SCOPE.md`) | **Replace/extend:** they still forbid a backend, auth, sync, paid services and an assistant, which conflicts with the 2.0 requirements. Needs owner approval. |

## 8. Proposed technical architecture (2.0)

```
Browser (local-first)                                   Server (Vercel, Node runtime)                 External
─────────────────────────────────────────               ─────────────────────────────────            ─────────────
IndexedDB: workspaces (plaintext, on device)             /api/ai  (typed ops + copilot)               LLM providers
  ├─ deterministic engine (unchanged)                      1 authN (session JWT)                       (router:
  ├─ AI assist: build minimal input per op                 2 authZ: profile ∈ user                      free-first →
  ├─ Sanitiser + "what will be sent" preview  ── POST ──►  3 budget check (USD 5/yr/profile)            paid fallback)
  ├─ Memory retriever (profile rules, history,             4 policy + re-sanitise (defence in depth)
  │   clarifications → compact facts)                      5 router → provider adapter ──────────────►
  ├─ Copilot UI (every page, page context)                 6 schema + engine validation, repair once
  └─ Tool executor: read tools run locally;   ◄── reply ── 7 meter tokens → budget ledger
     write tools = PROPOSALS → user confirms →             (never logs prompts/replies)
     existing gated engine functions
Sync: workspace → encrypt (WebCrypto AES-256-GCM,        Supabase (free tier): Auth, Postgres with RLS
  key from passphrase via PBKDF2/Argon2id) ── ciphertext ─► (profiles, encrypted blobs, budget ledger,
                                                           rate limits). The server never sees plaintext.
```

Principles:
- Deterministic layers run first, and only unresolved items reach the LLM.
- The LLM returns **proposals** (mappings, classifications, questions, rule drafts, tool-call intents). Only existing gated engine functions mutate state, after confirmation where the requirement says so.
- Approval is never an AI tool.
- Tool calling uses a closed allow-list with zod-validated arguments:
  - read tools: search transactions, explain a total, list open questions;
  - proposal tools: propose a correction, a rule, a category, or a budget;
  - navigate;
  - no approve/reopen/delete/export/share tools.
- Profile memory is kept on the device. The retriever sends only compact, sanitised facts for the active profile, so there is no server-side vector store in 2.0.

## 9. Privacy-appropriate AI provider strategy (recommendation)

1. **Routing by data class.** These are recommendations; current provider terms must be verified by the owner before enabling (**[U]**).
   - *Synthetic/demo* and *structure-only* payloads (column headers plus masked sample rows): **free tier** (e.g. Gemini free tier) is acceptable.
   - *Private transaction text, amounts and memory facts*: only a provider tier whose terms **exclude training on API data and limit retention**. Typically that is a paid API tier, which costs cents per year at this volume.
   - Free tiers commonly allow the provider to use submitted content to improve products. The repo's own docs already note this for Gemini.
2. **Provider-independent adapters:** Gemini (exists, repaired) plus one OpenAI-compatible adapter (covers OpenAI and others by base URL). The router tries the configured order and records which provider answered. No silent fallback to rules is ever labelled AI.
3. **Cost control:**
   - deterministic-first;
   - batch the pending items per month;
   - small/"lite" models for classification and schema identification, a larger model only for Copilot reasoning when needed;
   - cache by input hash per profile;
   - hard server-side cap of USD 5/profile/year, computed from reported token usage × a configured price table;
   - refuse with a clear "budget reached" label.
   - **[A]** Estimated usage: ~10–50k tokens per monthly reconciliation plus modest Copilot use, which is well under USD 1/year at lite-model prices. Verify against current price pages before relying on it.
4. **Payload rules:** never send files, account/card numbers, IBAN/UPI handles, names of private persons, IDs, credentials or OTPs. Send merchant descriptors (sanitised), signed amounts and currency only when the profile's policy allows. Show the user exactly what is sent.

## 10. Environment variables and deployment changes (names only, no values)

| Variable | Phase | Scope |
|---|---|---|
| `MONEYBHAI_AI_PROVIDERS` (ordered route, e.g. `gemini,openai`) — replaces `MONEYBHAI_AI_PROVIDER` (kept as an alias) | 1 | server |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | 1 | server |
| `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_BASE_URL` (optional, OpenAI-compatible) | 1 | server |
| `MONEYBHAI_AI_ACCESS_CODE` (interim owner gate until auth exists) | 1–2 | server |
| `MONEYBHAI_AI_MODE`, `MONEYBHAI_AI_PRIVATE_DATA_ALLOWED` (kept) | 1 | server |
| `MONEYBHAI_AI_ANNUAL_BUDGET_USD` (default 5) | 1 (display) / 3 (enforced) | server |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (public by design; RLS protects data) | 3 | client |
| `SUPABASE_SERVICE_ROLE_KEY` | 3 | server only |

Deployment changes:
- Set the variables per Vercel environment. Use separate keys or no keys for Preview, so preview URLs can't spend production budget.
- **Redeploy after every environment change.**
- Add a CSP (`connect-src 'self'` plus Supabase).
- Keep `/api/ai` on the Node runtime.
- Add a health/probe call to `npm run ai:live-check`, plus a Settings button that sends one tiny synthetic prompt and reports provider, model, latency and the exact error class.
- Add `money-bhai.vercel.app` to this cloud environment's network allowlist if production should be probed from Claude Code sessions.

## 11. Phased implementation plan

**Phase 1: Minimal working runtime LLM (first milestone).** Depends on: owner provides a valid key (§13 Q1–Q2).
- Fix error mapping (R7); add `model_unavailable`.
- OpenAI-compatible adapter plus a router with the ordered provider list.
- `ai:live-check` and a Settings "Test AI connection" button with provider, model, latency, tokens and error class.
- Persist the access code for the tab session (sessionStorage) instead of memory only. Optional, pending the owner's decision.
- Enable **one private-profile operation end-to-end**: `classify` of pending transactions. It requires private mode, owner opt-in, per-request consent and a "what will be sent" preview.
- Token usage is shown on every result.
- **Acceptance:**
  - `ai:live-check` shows a live answer for all 7 operations on synthetic data, run from this environment or by the owner.
  - The UI shows "Live AI — {provider} {model}" on a personal profile for the classify suggestions, and they flow into the preview as provisional.
  - An invalid key shows "credentials rejected".
  - A payload snapshot test proves no account numbers, e-mails or names are sent.
  - The existing 281 unit and 42 e2e tests stay green.

**Phase 2: Private-data AI across the workflow.** Depends on Phase 1.
- Schema identification for unfamiliar statements (headers plus sanitised samples), multilingual classification, account identification.
- Clarification-question generation and rule suggestions, both requiring user confirmation.
- Deterministic memory retrieval (profile rules, approved history, past answers) injected as compact facts.
- Hardened sanitiser.
- **Acceptance:**
  - Unseen-format fixtures (non-English, unfamiliar columns) are interpreted, with every amount matching the parsed source.
  - Suggestions never auto-become rules.
  - Prompt-injection fixtures, like the existing "Ignore previous instructions" line, have no effect.

**Phase 3: Backend foundation.** Depends on the owner's decision on Supabase/auth (Q3–Q5).
- Supabase Auth and Postgres with RLS. Profile ownership is enforced on `/api/ai`.
- Durable budget ledger (USD 5/yr/profile hard stop) and rate limits.
- E2E-encrypted sync of workspaces; optional encrypted statement backup with explicit consent.
- CSP.
- **Acceptance:**
  - Cross-profile and cross-user access tests fail closed.
  - Budget exhaustion blocks calls with a clear label.
  - The server stores only ciphertext, verified by test.
  - Restore on a second device reproduces the approved preview hashes.

**Phase 4: Five-page navigation + Copilot shell.**
- Overview · Upload & Process · Transactions · Monthly Expenses · Accounts & Settings, reusing the existing components. Reconcile splits into Upload & Process and Monthly Expenses, and Rulebook moves into Accounts & Settings.
- A Copilot panel on every page with page context and read-only tools.
- **Acceptance:** all existing journeys are rewired, e2e suites updated, and the Copilot answers "why is X total Y" with engine-computed numbers only.

**Phase 5: Conversational corrections and clarifications.**
- Proposal tools (correct a classification, set a personal share, answer a question, propose a rule or category) with a confirmation card. One-off vs permanent is chosen explicitly.
- **Acceptance:** every write goes through `decide()`, and nothing applies without confirmation. Approval, reopen, delete, export and share are not callable by the model (test).

**Phase 6: Analytics, budgets and exports.**
- Category budgets, drill-down to rows, AI budget suggestions (user-approved), CSV export.
- FX consolidation from user-provided or verified rates with provenance. Custom transaction types.
- **Acceptance:** dashboard, Excel, PDF and CSV totals reconcile to the approved ledger (automated parity test).

**Phase 7: Custom historical workbook updates.**
- Write approved months back into supported user workbook layouts, verified with synthetic workbooks.

**Phase 8: Hardening and release.**
- Security review, red-team prompt-injection suite, privacy review of payloads, docs, deployment and the owner's acceptance run.

## 12. Risks

- **Security:**
  - Prompt injection through statement text. Mitigated by untrusted wrappers, the tool allow-list and validators, but injection is never fully solvable, so proposals-only remains essential.
  - Key exposure via preview deployments.
  - `NEXT_PUBLIC_` misuse.
  - Encryption key loss (a passphrase model means unrecoverable data).
  - The interim access-code model is weak authentication; it is acceptable only for owner-only use.
- **Privacy:**
  - Free-tier provider terms may permit training on submitted data.
  - The sanitiser may miss personal names in merchant descriptors (e.g. peer-to-peer transfers). Name detection is heuristic.
- **Accuracy:**
  - LLM misclassification. Mitigated by the provisional label, the itemised preview and approval.
  - The model "reading" amounts. Mitigated: amounts always come from deterministic parsing, and text-PDF readings are validated line by line.
  - FX rates must never be inferred.
- **Cost:**
  - Copilot chat is the main cost driver. It needs context trimming and per-profile metering.
  - The in-memory limits in serverless don't bound spend until Phase 3.
- **Implementation:**
  - Next.js 16 / `cacheComponents` constraints on route config (`runtime` export already removed).
  - The navigation restructure touches most e2e specs.
  - The Supabase free tier pauses inactive projects. **[A]** Verify current free-tier limits.
  - The governance docs conflict with the 2.0 scope.
- **Process:** the session branch lags `main`. Future work should branch from `main`.

## 13. Decisions needed from the owner

1. **Paid fallback vs "free tiers only".** `CLAUDE.md` forbids paid APIs, while 2.0 allows a low-cost paid fallback within USD 5/profile/year. Do you approve a paid, no-training API tier for private transaction data? Which provider: Gemini paid tier, OpenAI, or another?
2. **Credentials for Phase 1 verification.** Will you provide a valid key, via the environment's secure credential form for this cloud session and in Vercel? The OpenAI credential currently attached to this environment returns 401 and should be rotated or removed.
3. **Backend choice.** Supabase free tier (Auth, Postgres with RLS, encrypted blobs, budget ledger) as previously planned for v2.0, or an alternative?
4. **Sync encryption key model.** Passphrase-only, where a lost passphrase means unrecoverable cloud data, or passphrase plus a printable recovery key?
5. **Private-data consent model.** Per-request consent, or a per-profile standing consent with a visible "what is sent" log? May sanitised merchant descriptors and amounts be sent?
6. **Audience.** Owner and invited users only, or public sign-up? This affects abuse controls and how soon the access code can be retired.
7. **Governance.** May I replace `RELEASE_SCOPE.md` (v1.0) and the conflicting `CLAUDE.md` constraints with a 2.0 scope that you approve?
8. **Branching.** The session branch was 13 commits behind `main`. May I push it fast-forwarded to `main` (no new commits) and develop Phase 1 there?
