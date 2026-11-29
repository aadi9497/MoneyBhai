# Runtime AI (backend-first Phase 2)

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
| Endpoint | `src/app/api/ai/route.ts` | `POST /api/ai` (typed operations only) and `GET /api/ai` (status, never secrets) |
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

| Variable | Value |
|---|---|
| `MONEYBHAI_AI_PROVIDER` | `gemini` to enable; empty = manual mode |
| `GEMINI_API_KEY` | your Google AI Studio API key (free tier) |
| `GEMINI_MODEL` | optional; default `gemini-2.5-flash-lite` |
| `MONEYBHAI_AI_ACCESS_CODE` | required for any live request; without it everything runs in local mode |
| `MONEYBHAI_AI_MODE` | `demo` (default) or `private` |
| `MONEYBHAI_AI_PRIVATE_DATA_ALLOWED` | `true` only after verifying the provider's data terms |
| `MONEYBHAI_AI_TIMEOUT_MS`, `MONEYBHAI_AI_REQUESTS_PER_MINUTE` | optional limits |

Local: put them in `.env.local` (git-ignored). Vercel: Project → Settings →
Environment Variables. Then `npm run ai:live-check` sends the synthetic demo
dataset through every operation and reports which ones a live model answered.
Free-tier providers may use submitted data to improve their products: keep
`demo` mode until that is acceptable for private financial data.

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

## Tests

- `tests/ai-runtime.test.ts`: runtime acceptance (scripted model double and
  fake HTTP; no frontend).
- `npm run ai:live-check`: real model requests on synthetic data, when
  credentials are configured.
