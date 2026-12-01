# Package B — secure personal financial intelligence: architecture and plan

**Status:** plan only. Nothing here has been implemented, configured or enabled. Real personal
financial processing stays **disabled** until Package B is built, tested and approved by the owner.

**Release blockers carried from Phase 1B:** personal-name detection and comprehensive private-data
sanitisation of every model-bound field. A user-visible payload preview, revocable per-profile
consent and a durable budget ledger are also required. See RELEASE_SCOPE (Phase 1C) and
STATEMENT_INTELLIGENCE §11.

## 1. Principles

- **Reuse, don't rewrite.**
  - The reconciliation library (`src/lib/reconciliation`) and the engine (`src/lib/finance`) stay
    unchanged.
  - The AI runtime (`src/lib/ai`) keeps its operations, deterministic validators and
    proposal-only contract.
  - Package B changes **who may call it, with what data, at what cost**.
- **Local-first.** Records stay in IndexedDB behind `src/lib/store/`. The cloud holds only
  authentication, authorisation, consent, the budget ledger and (later) ciphertext.
- **The server never sees plaintext records** except the minimal, sanitised, consented payload of
  a single AI request. It never holds keys that decrypt stored records.
- **Fail closed.** No consent, no budget reservation, a sanitisation failure or a provider whose
  terms are not eligible means no call, and the user is told why.

## 2. Architecture

```
Browser (Next.js app, per profile)
 ├─ local store (IndexedDB) — plaintext Workspace, as today
 ├─ sanitiser + PII detector (NEW, pure, src/lib/privacy/) — runs BEFORE anything leaves the device
 ├─ payload preview + consent UI (NEW) — shows exactly what will be sent
 ├─ Supabase Auth client (NEW) — session for the invited user
 └─ crypto (NEW, later step) — client-side encryption of the Workspace for sync
        │ HTTPS, Supabase session JWT + same-origin
        ▼
Next.js server routes (Vercel)
 ├─ /api/ai (existing) — adds: verify the JWT → check profile membership → check consent
 │    → check provider eligibility → reserve budget (atomic) → re-sanitise (defence in depth)
 │    → model → deterministic validation (existing) → settle actual cost → reply
 └─ server-only Supabase client (service role / secret key) — budget and consent RPCs only
        │
        ▼
Supabase (Postgres + Auth)
 ├─ auth.users — invited users only (signups disabled)
 ├─ profiles, profile_members — independent authorisation per profile (RLS)
 ├─ ai_consents — revocable, per profile, versioned scope
 ├─ ai_budget_ledger — reservations and settlements (USD micro-units, integers)
 ├─ ai_requests_log — privacy-safe record: operation, counts, tokens, cost, never content
 └─ encrypted_snapshots (later) — ciphertext and metadata only
```

## 3. Components, dependencies and parallelism

| # | Component | Depends on | Can run in parallel with |
|---|---|---|---|
| B1 | **Supabase project, schema and RLS**: profiles, members, consents, budget ledger, request log, invited-user auth | owner setup (§5) | B3, B4, B6 |
| B2 | **Auth in the app**: sign-in (magic link or OTP), session handling, profile ↔ cloud profile link, invite flow | B1 | B3, B4 |
| B3 | **Local sanitiser and PII detector** (`src/lib/privacy/`, pure): personal names (counterparty heuristics plus a name lexicon plus person-to-person rails), account/card/IBAN/UPI/handles, e-mail and phone addresses, government ids, addresses; field-by-field minimisation of every operation's payload | none | everything |
| B4 | **Payload preview and consent UI**: per profile, per operation scope, revocable; shows the exact sanitised payload | B3 (preview); B1 (stored consent) | B1, B2 |
| B5 | **Server gate in `/api/ai`**: JWT → membership → consent → eligibility → budget reservation → re-sanitise → existing runtime → settlement | B1, B2, B3 | B6 |
| B6 | **Budget ledger**: `reserve_ai_budget()` and `settle_ai_budget()` Postgres functions (atomic, row-locked, idempotent by request id); USD 5 per profile per year, integer micro-USD | B1 | B3, B4 |
| B7 | **Provider eligibility**: config that records whether the provider's terms allow private data (Gemini paid tier: prompts not used to improve products; the free tier is not eligible); `MONEYBHAI_AI_PRIVATE_DATA_ALLOWED` stays false until the owner verifies | owner decision (§5.4) | everything |
| B8 | **Personal statement understanding**: `identify_statement_schema` for personal files — the same verifier pipeline, with the canonical-fixture check replaced by sanitiser output and a header/sample-only payload | B3, B5 | B9 |
| B9 | **Personal transaction classification**: `classify_transactions` for personal profiles — the profile snapshot and history become consented, sanitised inputs; the existing evidence-sufficiency policy, bulk guard and review flow are reused unchanged | B3, B5 | B8 |
| B10 | **Client-side encryption foundation**: WebCrypto AES-256-GCM, key derived with PBKDF2-SHA-256 (≥600k iterations) or Argon2id (libsodium), a random data key wrapped by a passphrase key and a printable recovery key; encrypted snapshot upload and download with versioning | B1 (storage table), B2 | B3–B9 |

**Critical path:** owner setup → B1 → B2 → B5 → B8/B9 → end-to-end tests → owner acceptance.
B3, B4 (UI part), B6 (SQL) and B10 (crypto library) can start immediately and in parallel.

**Packages C–E in parallel:** the five-page navigation and Copilot shell, analytics and budgets,
and the custom workbook updates touch mostly UI and report code. They can proceed on separate
branches while B1–B6 are built, provided they do not call AI with personal data before B5 lands.

## 4. Key design decisions

- **Budget:** reserve the worst case before the call (input estimate plus the output limit, at the
  configured price), then settle to the actual cost from provider usage. Unspent reservations are
  released. The ledger is append-only, and the annual window is per profile and calendar year.
  Requests are refused when the reservation would exceed USD 5.00 (5,000,000 micro-USD).
- **Consent:** a record of `(profile_id, scope, version, granted_by, granted_at, revoked_at)`,
  checked on every request. Revocation takes effect on the next request; the local UI hides AI
  actions.
- **Sanitisation:** deterministic and local first; the server re-runs the same detector as a
  second line. A payload that still contains a detected identifier is refused, not silently
  redacted twice.
- **Logging:** counts, token usage, cost and outcome codes only. Never prompts, descriptions or
  amounts.
- **No new crypto protocols:** standard AEAD and KDFs only. The server stores ciphertext and the
  wrapped-key metadata; the user's passphrase or recovery key never leaves the device.

## 5. Owner setup — one consolidated checklist

Do these together. Nothing in Package A needs them; nothing is enabled by doing them. Never paste
secret values into a conversation: enter them only in the Supabase, Vercel and cloud-environment
settings pages.

### 5.1 Supabase

1. Create a Supabase project. Choose the region closest to the users (for example
   `ap-southeast-2` for Australia, or the EU if EU users dominate), and save the database password
   in a password manager.
2. **Authentication → Providers → Email:** enabled. **Authentication → Sign In / Up:** turn
   **off** "Allow new users to sign up" (invited users only). Turn on e-mail confirmation.
3. **Authentication → URL configuration:**
   - Site URL `https://money-bhai.vercel.app`.
   - Redirect URLs: `https://money-bhai.vercel.app/**` and `http://localhost:3000/**`.
   - Add Vercel preview URLs only if Preview is ever used.
4. **Authentication → SMTP:** configure a custom SMTP sender (for example Resend, Postmark or
   SES). The built-in sender is rate-limited and meant for testing only.
5. **Project Settings → API keys:** note the project URL, the **publishable** (anon) key and the
   **secret** (service-role) key. The secret key must only ever go into Vercel Production
   environment variables.
6. Invite the owner's own user first (**Authentication → Users → Invite**), then invited users
   later.

### 5.2 Vercel — Production environment variables (Preview stays without secrets)

| Variable | Value | Exposed to browser |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL | yes (public) |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | publishable (anon) key | yes (public; RLS protects data) |
| `SUPABASE_SECRET_KEY` | secret (service-role) key | **no** — server only |
| `MONEYBHAI_AI_BUDGET_USD_PER_PROFILE_YEAR` | `5` | no |
| `MONEYBHAI_AI_PRICE_INPUT_PER_MTOK` / `..._OUTPUT_PER_MTOK` | the model's current list prices | no |
| `MONEYBHAI_AI_PRIVATE_DATA_ALLOWED` | **leave `false`** until §5.4 is done and B is accepted | no |

The existing `GEMINI_API_KEY`, `GEMINI_MODEL`, `MONEYBHAI_AI_PROVIDER`, `MONEYBHAI_AI_MODE` and
`MONEYBHAI_AI_ACCESS_CODE` stay as they are.

### 5.3 Claude cloud development environment

For integration tests against a **separate development** Supabase project, never production:
1. add the development project's host to the network allow-list;
2. store its secret key as a network secret (the same mechanism as the Gemini key).

Create the development project with the same settings as §5.1.

### 5.4 Decisions only the owner can make

1. **Gemini paid tier for private data.** The free tier's terms allow Google to use content to
   improve products, so it is not eligible for personal data. Enabling billing on the Gemini
   project, with a budget alert at a low threshold (for example USD 5 per month), is your
   decision. Without it, Package B can be built and tested on synthetic data, but personal AI
   stays off.
2. **Region and data residency** of the Supabase project.
3. **Invited users list** for the private release.
4. **Encryption recovery policy:** a printable recovery key only (recommended), or also an
   owner-held escrow (not recommended).

## 6. Seven-day risks

1. **External setup latency:** custom SMTP domain verification and Gemini billing activation can
   take hours to days. Do §5 first.
2. **Personal-name detection quality:** heuristics plus a lexicon need careful evaluation on
   synthetic names across languages. It is a release blocker, so it gets the most test time.
3. **Encrypted sync** is the largest piece. Within seven days, deliver the foundation (keys,
   encrypt/decrypt, snapshot upload and restore), not multi-device conflict resolution.
4. **Provider latency:** with shorter replies, classification took 2.6–3.8 s per request in the
   second evaluation. The 45 s per-request timeout and the route's 60 s limit leave headroom, but
   larger personal batches should stay at 25 or fewer transactions.
5. **Scope pressure from Packages C–E:** keep them off personal AI until B5 is accepted.
