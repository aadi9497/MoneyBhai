# Runtime AI (backend-first Phase 2; MoneyBhai 2.0 Phase 1A)

The validated reconciliation skill's interpretation layer, executable by the
deployed app without Claude Code. **The model proposes; the user decides;
deterministic code calculates; only an approved preview becomes official.**

## What runs where

| Layer | Code | Role |
|---|---|---|
| Instructions | `src/lib/ai/skill-instructions.generated.ts` | Generated from `.claude/skills/moneybhai-financial-reconciliation` (`npm run ai:instructions`); a test fails if out of date |
| Operations | `src/lib/ai/operations.ts` | Six capabilities: prompt builder, reply schema (zod), engine-level validation |
| Runtime | `src/lib/ai/runtime.ts` | Privacy policy, per-profile rate limit, per-profile cache, one bounded repair attempt, honest outcome envelope |
| Providers | `src/lib/ai/providers.ts` | `LlmProvider` interface; `GeminiProvider` (timeouts, bounded retries, error mapping); `ManualProvider` (no AI) |
| Workflow | `src/lib/ai/assist.ts` | `workflowState()` (the skill's gates as a state machine), per-step AI permissions, workspace-level helpers that apply results only through the gated engine functions |
| Browser | `src/lib/ai/remote.ts` | `RemoteAiRunner`: the local workspace stays on the device; only the minimal operation input is POSTed |
| Endpoint | `src/app/api/ai/route.ts` | `POST /api/ai` (typed operations only) and `GET /api/ai` (status, never secrets). Body shapes: `{operation, datasetId}` (server-held demo dataset), `{operation: "identify_statement_schema", fixture: {sha256}, profileId, input}` (the uploaded approved synthetic fixture, verified row by row — see [STATEMENT_INTELLIGENCE.md](STATEMENT_INTELLIGENCE.md)), `{operation, profileId, consent, input}` (private mode; refused unless enabled) |
| Diagnostics | `src/lib/ai/diagnostics.ts`, `src/lib/ai/server/*`, `src/app/api/ai/diagnostics/route.ts` | Protected connection test on synthetic data (Phase 1A) |
| Demo | `src/lib/ai/demo-datasets.ts`, `demo.ts` | Approved synthetic datasets held on the server for the restricted live demonstration |

## Capabilities

| # | Operation | Input (minimal, redacted) | Accepted only if | Result | Fallback (labelled, never "AI") |
|---|---|---|---|---|---|
| 1 | `interpret_tabular` | headers + ≤8 sample rows | every column exists; required roles present; no column twice | column roles (date format, sign and posting-date use are **never** set by AI — they stay the user's confirmations) | deterministic column analysis |
| 1 | `interpret_text` | numbered lines | `validateInterpretedRows` passes against the **original** lines (dates, amounts, descriptions, DR/CR, totals) | an interpretation for `extractInterpreted` | manual entry / CSV export |
| 2 | `identify_account` | first lines + configured accounts | the account exists; currency mismatch → low confidence | account match or a new-account proposal | last-four-digits match |
| 3 | `interpret_rule` | the rule text + categories, accounts, income sources | structured form parses; ids exist; no shared/reimbursement/excluded actions | an `add_rule` decision **for the user to confirm** | guidance in the user's words |
| 4 | `classify` | only transactions the deterministic layers left `pending` | category active; income source exists; direction plausible; unknown ids dropped | provisional suggestions (lowest precedence; shown as "llm interpretation provisional" in the preview) | stays open as a question |
| 5 | `questions` | open items + this month's lines + profile facts | transaction ids exist; not already asked | interpreter questions that must be answered before approval | the engine's deterministic questions |
| 6 | `insights` | approved figures only | every number stated is one of the given figures | short insights | deterministic summary |
| 7 | `identify_statement_schema` (Phase 1B.1) | the **uploaded file's own** sanitised header + ≤24 sample rows, sent with origin `approved_fixture`; the server verifies every row against the approved synthetic fixture allowlist | headers, indices and roles fit the sample; then `verifyProposal` checks the whole file in the browser | a schema proposal for the user to confirm, applied by the deterministic `applyMapping` | MoneyBhai's local column detection (no AI) |
| 8 | `classify_transactions` (Phase 1B.2) | open transactions (pending, generic-keyword or earlier-AI only) of an **approved synthetic classification fixture**, ≤25 per request, with the **unchanged approved synthetic profile context** (categories, definitions, rules, approved history); origin `approved_fixture`; the server verifies every field and rebuilds the input | ids, categories, subcategory parents, income sources, cited rules/history exist; direction plausible; material types, high uncertainty and card-credit income forced to confirmation; evidence-sufficiency policy (instruction-like text, opaque intermediaries, multi-purpose merchants without stated purpose, definition inclusions and exclusions) keeps weak evidence out of bulk acceptance; option labels must match their types; one 45 s attempt, no transport retries; unanswered or invalid items stay unresolved | proposals with review status (`proposed` / `needs_confirmation` / `needs_information` + question and options), bound to the request hash; accepted only by one-time user decisions — see [TRANSACTION_INTELLIGENCE.md](TRANSACTION_INTELLIGENCE.md) | transactions stay open as questions for the user |

## Gates the model cannot bypass

- Source collection, coverage, the mandatory questions, the preview hash and
  approval are the existing executable gates in `src/lib/reconciliation/`.
- `workflowState()` allows each AI operation only at its step; approval is
  never an AI operation. A test asserts that no `src/lib/ai` module can call
  approval, reopening or output writers.
- AI never sets amounts: replies carry no amounts that are used, and every
  counted amount comes from the document's own parsed value.

## Privacy, security and cost

- **Demo mode (default, server-enforced):** a request can only *name* an
  approved synthetic dataset held on the server; the endpoint cannot be used
  as a general LLM proxy.
- **Owner access code (quota protection):** live AI runs only for requests
  carrying `MONEYBHAI_AI_ACCESS_CODE` in the `x-moneybhai-ai-code` header
  (compared in constant time). Every other request is answered by the
  labelled manual fallback, so a public deployment cannot exhaust the owner's
  free-tier quota. With no code configured, live AI is never used.
- **Private mode:** only when `MONEYBHAI_AI_MODE=private` **and**
  `MONEYBHAI_AI_PRIVATE_DATA_ALLOWED=true` (set by the owner after verifying the
  provider's data-handling terms) **and** the user consents per request.
- Minimisation and redaction: original files are never sent; only the lines an
  operation needs. Long digit runs keep their last four digits; e-mail
  addresses are removed. Model text copied from redacted lines is restored
  from the original before validation.
- Document text is wrapped as untrusted data; replies are schema-validated.
- Limits: per-profile requests per minute, per-IP limit at the endpoint,
  256 KB request cap, timeouts, at most two retries for 429/5xx/timeouts,
  one repair attempt for an invalid reply.
- Cost: deterministic layers run first (confirmed mappings, the user's rules,
  policies, learned merchants), so only what remains is sent; identical
  requests are served from a per-profile cache (labelled "cached").
- Keys are read from server-side environment variables only (no
  `NEXT_PUBLIC_`), sent in the `x-goog-api-key` header (never the URL), and
  never returned by `GET /api/ai`.

## Configuration (server-side environment variables)

| Variable | Kind | Value |
|---|---|---|
| `MONEYBHAI_AI_PROVIDER` | configuration | `gemini` to enable; empty = manual mode |
| `GEMINI_API_KEY` | **secret** | a Google AI Studio (Gemini API) key |
| `GEMINI_MODEL` | configuration | optional; default `gemini-3.1-flash-lite` |
| `MONEYBHAI_AI_ACCESS_CODE` | **secret** | required for any live request and for the connection test; without it everything runs in local mode |
| `MONEYBHAI_AI_MODE` | configuration | `demo` (default) or `private` (not used by any screen yet) |
| `MONEYBHAI_AI_PRIVATE_DATA_ALLOWED` | configuration | `true` only after verifying the provider's data terms (Phase 1C) |
| `MONEYBHAI_AI_TIMEOUT_MS`, `MONEYBHAI_AI_REQUESTS_PER_MINUTE` | configuration | optional limits |

Local: put them in `.env.local` (git-ignored). Vercel: Project → Settings →
Environment Variables, then **redeploy** (variables apply only to new
deployments).
- `npm run ai:connection-test` makes one real call and exits 0 only when live AI
  is verified.
- **Claude Code cloud environment:** store the key as a network secret instead of
  a variable: host `generativelanguage.googleapis.com`, header `x-goog-api-key`,
  no prefix. Then run `npm run ai:connection-test:proxy`.
  - It sends no key header; the proxy adds one only when it is absent.
  - It sets `NODE_USE_ENV_PROXY=1`, because Node's built-in `fetch` otherwise
    bypasses the proxy and Google sees no key.
  - The key never exists on the machine. Without injection the call fails, so it cannot pass.
- `npm run ai:live-check` sends the synthetic demo dataset through every
  operation and reports which ones a live model answered.

Free-tier data may be used by the provider to improve its products. Google's
pricing page marks the free tier "Used to improve our products: Yes" and the
paid tier "No". So keep `demo` mode until a no-training tier is configured
for private data (Phase 1C).

## Gemini adapter (Phase 1A)

- **Endpoint:** `POST https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent`.
  - The key goes in the `x-goog-api-key` header, never in the URL, and is read on the server only.
  - Google now labels `generateContent` "legacy" but still supports it. Migrating to the Interactions API is a later, separate decision.
- **Structured output:** every request sets `responseMimeType: application/json` and also states the schema in the prompt. The connection test additionally asks for native enforcement (`responseJsonSchema`).
- **Temperature:** Gemini 3 and later keep the default temperature, following Google's guidance, so none is sent. Older families keep the requested value.
- **Thinking:** no thinking configuration is sent. Flash-Lite defaults to minimal thinking, and any thinking tokens reported (`thoughtsTokenCount`) are shown.
- **Failure classes:** each is distinct, with MoneyBhai's own fixed message; the provider's text is never passed on. Both Google error formats are understood: the legacy RPC style (`INVALID_ARGUMENT` with reason `API_KEY_INVALID`, observed live) and the newer string codes (`authentication`, `model_not_found`, `failed_precondition`, `payment_required`, `quota_exceeded`, …).

| Code | Cause | Retried |
|---|---|---|
| `missing_credentials` | no `GEMINI_API_KEY` (no request is made) | no |
| `invalid_credentials` | 400 INVALID_ARGUMENT / `API_KEY_INVALID`, or 401 | no |
| `permission_denied` | 403 (restricted or leaked key, API not enabled, project not eligible) | no |
| `model_unavailable` | 404 NOT_FOUND, or "model not found / not supported" | no |
| `billing_required` | 400 FAILED_PRECONDITION (billing or region), 402 | no |
| `quota_exhausted` | 429 RESOURCE_EXHAUSTED (`rate_limit_exceeded`, `quota_exceeded`) | yes, except a daily quota (`quota_exceeded`) |
| `timeout` | no reply within `MONEYBHAI_AI_TIMEOUT_MS`, or 408 | yes |
| `network_error` | DNS, TLS or connection failure | yes |
| `provider_error` | 5xx | yes |
| `invalid_response` | not valid JSON, or cut off at the token limit | no (the runtime makes one repair attempt for schema failures) |
| `bad_request` | any other 4xx | no |

## AI connection test (Phase 1A)

`POST /api/ai/diagnostics` (Settings → AI assistance → **Test AI connection**)
and `npm run ai:connection-test` run the same test (`src/lib/ai/diagnostics.ts`).

- **What is sent:** eight fixed, fictional merchant descriptions in German, Italian, Spanish, Portuguese, Finnish and Japanese. No personal or financial data. The model classifies each one into a fixed category list.
- **Why a canned answer cannot pass:**
  - Every run uses fresh random ids, a random order and a random nonce the model must echo.
  - MoneyBhai's own keyword rules recognise none of the descriptions (reported as `deterministicBaseline`, and tested to be 0).
  - Only a provider on the genuine-provider list (`gemini`) can verify; the manual provider and test doubles are refused.
  - The reply must carry Google's own evidence (`modelVersion` or `responseId`).
  - Passing needs at least 7 of 8 correct, with every id answered exactly once.
- **No fallback, no cache, no retry of a wrong answer:** the result is `live_verified`, `failed` (with a safe failure code and the action to take) or `not_configured`.
- **Protection:** the endpoint accepts no input. Before any model call it requires:
  1. same origin;
  2. at most 5 attempts per client per 10 minutes;
  3. a configured owner access code (otherwise 403);
  4. that exact code in the `x-moneybhai-ai-code` header (otherwise 401);
  5. at most one test per 15 seconds per server instance.
  These limits live in memory per instance. Durable limits come with the Phase 1C backend.
- **Shown in Settings:**
  - provider, model, and whether a key is configured (never the key);
  - verified or not, and the last successful test;
  - the safe failure reason and action;
  - latency, tokens (input, output, thinking), and the result source (genuine model reply vs nothing substituted).
  - The last results are kept in this browser's local storage; they hold diagnostic metadata only.

## In the app (frontend integration)

- On load, the browser asks `GET /api/ai` once for the status. It shows
  **"Local mode — no external AI provider configured"** unless a provider is
  configured. If the request fails, the app stays in local mode. No other AI
  request is made unless the user presses an "Ask AI" button.
- "Ask AI" buttons appear **only in the synthetic demo** and only when a
  provider is configured. They cover column mapping, reading a text
  statement, document-specific questions, classifying the month,
  interpreting the demo's sample rule, and insights. Each one sends only the
  approved demo dataset's id and the operation (`origin:
  approved_synthetic`).
- **Private cloud AI is disabled in this release.** No screen sends a
  personal profile's data to `/api/ai`.
- Every AI outcome is read through `describeAiResult()` (`src/lib/ai/result.ts`), which separates four cases:
  - **Live AI — Gemini:** a fresh model reply that passed every check.
  - **Cached AI suggestion — Gemini; no new API call:** an earlier reply for
    identical input, reused from the server's per-profile cache. It is just as
    usable as a fresh reply, because it passed the same schema checks when it
    was first made, and operation-level checks (such as matching every row to
    its document line) run again on every use. It is never labelled as fresh
    inference.
  - **Local rules / manual fallback:** MoneyBhai's deterministic result, never
    labelled as AI.
  - **AI unavailable — reason:** a fixed, sanitised reason per error code.
    Provider messages, keys and document text are never shown.
  Items in the workflow are also labelled *Your decision*, *Rule*,
  *AI suggestion* or *Calculated*.
- With a provider configured, a request without the owner access code is
  answered locally with `access_code_required` ("live AI needs the owner's
  access code"), not "not configured". No model is called.
- The access code is entered in Settings → AI assistance and kept in memory
  only, never in storage.

## Workflow gates in the app

AI classification is offered only at the clarification and preview steps, and AI questions only at the clarification step (`AI_ALLOWED`). The app shows each AI button only when the browser's own month allows it. Otherwise it names the missing prerequisite (`aiAvailability()`), for example "finish the Sources step first", or "this month is approved; start a revision". The gates themselves are unchanged.

A preview counts toward the approval step only if it was shown after the latest reopening and still matches the records. A revision is therefore a new draft, where AI classification is offered again.

## Grounded insights (one financial model)

AI insights use the same approved overview model (`overviewModel`, with the user's filters) as the Overview KPIs, charts, calculated insights and the PDF (`src/lib/app/insights-context.ts`):

- **Structured insights, no model-written numbers.**
  - The deterministic engine supplies the approved metrics and the calculated relationships: each category's share of personal expenditure, month-on-month changes, the category ranking, surplus or deficit, and savings-rate bands.
  - The model receives only labels and these relationships, in words. It is given no value it could copy.
  - It returns structured insights: `type` (`top_category`, `spending_concern`, `savings_opportunity`, `savings_performance`, `income_vs_expenditure`, `category_change`, `money_flows`, `general_observation`), `metricIds`, `title`, `observation` and an optional `action`.
  - MoneyBhai shows every cited figure itself, with its label ("Figures (verified by MoneyBhai): …").
- **Claim checks** (`validateInsight`). An insight is rejected if it:
  - writes any digit (except a year that names the period);
  - cites an unknown metric, no metric or more than four;
  - cites metrics that do not fit its type;
  - calls a category the largest when it is not;
  - contradicts the sign of net savings or the direction of a change;
  - has no explanation.
  Ordinary formatting is accepted: ids in `{{ }}`, a metric's exact label instead of its id, different case, Title Case types, Markdown emphasis.
- **Sanitised diagnostics.** Rejections are counted by reason code only (for example "1 wrote a number itself"), with no figures, records or prompts, and shown to the user. If every insight fails, no AI insight is shown and the calculated insights remain.
- **Synthetic demo, privacy-preserving.** The browser sends only references to the server-held dataset: which of its documents, each of its own transaction ids with the chosen type and category id, the filters, and the hash of the figures it shows. It sends no amounts and no text. The server rebuilds that approved ledger from its own synthetic statements with the deterministic engine (`src/lib/app/demo-ledger.ts`, outside `src/lib/ai`). It calls the model only if its metrics hash equals the browser's.
- **Unreproducible views get calculated insights only.** This covers manual entries, other files, personal amounts, renamed categories and other approved months. The app never uses an unreconciled draft.
- **Exact context or nothing.** The browser accepts a reply only if it carries the same context hash, and re-checks every claim.
- **Caching follows the context.** Cache entries are keyed by the exact metrics, the operation and the model. Displayed insights are bound to the figures, filters and approved ledger versions. They hide when any of these changes and are then left out of the PDF.

## Tests

- `tests/ai-runtime.test.ts`: runtime acceptance (scripted model double and
  fake HTTP; no frontend).
- `tests/ai-diagnostics.test.ts`: every Gemini failure class (fake HTTP shaped
  like Google's replies), the connection test (replayed or wrong answers and
  test doubles cannot verify), the protected endpoint (unauthorised, cooldown,
  attempt limit) and the status endpoint (no secrets).
- `e2e/ai-diagnostics.spec.ts`: the Settings panel in local mode, and with the
  endpoints intercepted for verified, failed and unauthorised results.
- `npm run ai:connection-test`: ONE real model call on synthetic data, when
  credentials are configured.
- `npm run ai:live-check`: real model requests on synthetic data, when
  credentials are configured.
