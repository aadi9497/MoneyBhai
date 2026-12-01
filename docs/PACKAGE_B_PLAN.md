# Package B — secure personal financial intelligence (Phase 1C)

**Status (2026-12-01):** the offline foundations are built and tested on branch
`claude/package-b-secure-intelligence`. Nothing is activated:
- no Supabase project is connected;
- no personal-data AI exists;
- no paid billing is enabled;
- no real data has been processed.

Activation needs the owner's setup (§6) and an explicit approval at each gate (§5).

**Not reduced:** the agreed functionality is kept in full. That includes encrypted cross-device
synchronisation, recovery, invited-user access, independent profile authorisation, consent, the
durable USD 5 per profile per year budget, and secure personal statement understanding and
transaction classification.

## 1. Principles

- **Reuse, don't rewrite.** The engine (`src/lib/finance`), the reconciliation library
  (`src/lib/reconciliation`) and the AI runtime (`src/lib/ai`, with its operations, deterministic
  validators and proposal-only contract) are unchanged. Package B adds *who may call it, with what
  data, at what cost*, and the encrypted copy for other devices.
- **Local-first.** Plaintext records stay in IndexedDB behind `src/lib/store/`. The cloud holds:
  - authentication;
  - membership;
  - consent;
  - the budget ledger;
  - a request log with no content;
  - **ciphertext** snapshots.
- **The server can never decrypt records.** It holds no data key, passphrase or recovery key.
  The only plaintext it sees is the minimal, sanitised, consented payload of one AI request, and
  it keeps none of it.
- **Fail closed:** without eligibility, a sign-in, membership, consent, a clean payload and a
  budget reservation, nothing is sent, and the user is told which condition failed.
- **Standard cryptography only:** WebCrypto AES-256-GCM, PBKDF2-SHA-256, HKDF-SHA-256 and
  Supabase's signed JWTs (verified with `jose`). No custom protocols.

## 2. Architecture

```
Browser (Next.js app)                                   Vercel server routes            Supabase (Postgres + Auth)
───────────────────────────────────────────────         ───────────────────────         ─────────────────────────────
IndexedDB Workspace (plaintext, as today)               /api/ai  (existing)             auth.users (invited only)
 │                                                       │ + private gate (B5):          profiles, profile_members (RLS)
 ├─ privacy layer (B3)  ──► sanitised payload ──────────►│   eligibility                 ai_consents (revocable)
 │    names → [person-n], ids → [card]/[iban]/…          │   JWT (jose, JWKS)  ◄──────── signed access token
 ├─ payload preview + consent UI (B4) ──── consent ─────►│   membership       ─────────► has_profile_role()
 ├─ Supabase Auth client (B2): sign-in, session          │   consent          ─────────► ai_consents
 ├─ crypto (B10): DEK, passphrase, recovery key          │   residual scan (privacy)
 │    encrypt(gzip(Workspace)) ──── ciphertext ─────────►│   reserve budget   ─────────► reserve_ai_budget() (locked, atomic)
 └─ sync planner (B11): push / pull / conflict           │   → runtime (existing) → Gemini (paid, no training)
                                                         │   settle / release ────────► settle_/release_ai_budget()
                                                         │   log (no content) ────────► ai_request_log
                                                         └─ snapshots: put (CAS) ──────► encrypted_snapshots (ciphertext)
```

## 3. Components and status

| # | Component | Where | Status |
|---|---|---|---|
| B1 | **Supabase schema, row-level security and functions**: profiles, members, consents, budget limits and reservations, request log, encrypted snapshots; atomic `reserve_ai_budget` / `settle_ai_budget` / `release_ai_budget`; compare-and-swap `put_encrypted_snapshot` | `supabase/migrations/20261201000000_package_b_foundation.sql` | ✅ written; **tested offline in PGlite** (Postgres 18) with a Supabase auth stand-in (`tests/supabase-foundation.test.ts`, 8 tests). ⬜ apply to the development project, then production (owner setup) |
| B2 | **Auth in the app**: invite-only sign-in (e-mail OTP or magic link), session, link local profile ↔ cloud profile, invite members | app | ⬜ needs the Supabase project (and `@supabase/supabase-js`) |
| B3 | **Privacy layer**: identifiers with check digits, multilingual personal names, pseudonyms, payload minimisation, residual check | `src/lib/privacy/` | ✅ built and tested (`tests/privacy.test.ts`; held-out recall 28/28 — see [PRIVACY_SANITISATION.md](PRIVACY_SANITISATION.md)) |
| B4 | **Consent and payload preview**: disclosure, per-operation scope, revocation, versioned policy | `src/lib/consent/` (model) · UI ⬜ | ✅ model and checks; ⬜ Settings UI and preview dialog |
| B5 | **Server gate for personal-data AI**: eligibility → JWT → membership → consent → residual scan → budget reservation; settle or release afterwards | `src/lib/ai/server/private-gate.ts`, `src/lib/auth/jwt.ts` | ✅ built and tested (`tests/private-gate.test.ts`; fails closed in order; parallel requests cannot overspend). **Not wired into `/api/ai`** |
| B6 | **Budget accounting**: integer micro-USD, worst-case reservation, actual-cost settlement, the Supabase RPC client and an in-memory twin for tests | `src/lib/budget/` | ✅ built and tested; ⬜ Settings "AI budget used this year" display |
| B7 | **Provider eligibility**: private mode, owner allowance and **attested** no-training terms (Gemini paid tier); the free tier is never eligible | `src/lib/ai/eligibility.ts` | ✅ built and tested; ⬜ the owner's billing decision |
| B8 | **Personal statement understanding**: `identify_statement_schema` for personal files through B3 and B5 (header plus ≤24 sanitised sample rows; preamble rows reduced to labels, as today) | runtime plus UI | ⬜ after B2 and B5 |
| B9 | **Personal transaction classification**: `classify_transactions` for personal profiles. The snapshot, rules and history become consented, sanitised inputs; the evidence-sufficiency policy, bulk guard, review flow and approval gate are reused unchanged | runtime plus UI | ⬜ after B2 and B5 (`sanitizeClassificationPayload` is ready) |
| B10 | **Client-side encryption and recovery**: data key, passphrase key (PBKDF2 ≥600k), printable recovery key with checksum (HKDF), passphrase change, recovery-key rotation, snapshots bound to profile and version | `src/lib/crypto/envelope.ts` | ✅ built and tested (`tests/encryption-sync.test.ts`). ⬜ UI (set passphrase, print recovery kit, unlock on a new device) |
| B11 | **Cross-device sync**: push, pull, conflict (both changed: the user chooses, nothing merged automatically, approved months immutable), rollback detection; server compare-and-swap versions | `src/lib/sync/plan.ts` and B1 | ✅ planner and server CAS tested. ⬜ transport and UI (after B2) |

### 3.1 Recorded UX and provenance observations (from the Package A production check)

1. **All Transactions shows "Your decision" for the pharmacy**, which was classified by profile
   A's confirmed rule.
   - *Verified:* provenance is retained. The transaction's classification source is still
     `user_rule`, with its rule id. The label comes from `layerOf()`
     (`src/lib/reconciliation/review.ts`), which deliberately groups confirmed user rules with
     user decisions. The reconciliation summary counts it as rule-based, hence the mismatch.
   - *Planned improvement (UX package):* a distinct "Your rule" label with the rule name, keeping
     "Your decision" for individual decisions.
2. **Classification completion is not visually distinguished from pending currency conversion.**
   A classified foreign-currency transaction still shows an open "Foreign-currency amounts"
   question.
   - *Planned improvement:* separate status chips, "Classified ✓" and "AUD amount needed", on the
     classification step and in All Transactions.

## 4. Data flows

**Personal transaction classification** (B9). This is the same pipeline as the synthetic one,
with these differences:
1. The browser builds the plan (the same eligibility rules: only unresolved, keyword-only or
   earlier-AI transactions; never ones decided by the user, rules, policies or history).
2. `sanitizeClassificationPayload(input, { knownNames, businessNames })` produces the sanitised
   payload and a preview report. If `residual` is not empty, nothing is offered for sending.
3. The user sees the **payload preview** (the exact text that would be sent) and the consent
   disclosure. Consent is stored per profile in Supabase.
4. `POST /api/ai` with the Supabase access token and the sanitised payload. The server gate runs
   (eligibility, JWT, membership, consent, residual scan, budget reservation), then the existing
   runtime, Gemini, the deterministic validation, and settlement.
5. The browser applies the proposals through the existing review and approval flow. A pseudonym
   is never written into records: proposals are keyed by transaction id.

**Encrypted sync** (B10, B11):
1. On the first device, the user sets a passphrase. MoneyBhai creates the data key and shows the
   **recovery kit** once, to print or store.
2. The key envelope (wrapped keys and KDF parameters) is uploaded with each snapshot. The
   snapshot is `encrypt(gzip(Workspace))` and is bound to its profile and version.
3. On another device: sign in, download the latest snapshot and envelope, unlock with the
   passphrase (or the recovery key), decrypt, and store locally.
4. Each change sets `dirty`. Sync runs `planSync`, which decides push (compare-and-swap with the
   expected version), pull, conflict (the user chooses) or rollback detected (sync paused).

## 5. Activation sequence and approval gates

| Gate | What happens | Needs |
|---|---|---|
| G0 (now) | Offline foundations on this branch; tests green | review of this plan |
| G1 | Apply the migration to a **development** Supabase project; wire B2 (auth) and B5 (gate) behind configuration; end-to-end tests against development with **synthetic** profiles | owner setup §6.1 and §6.3 |
| G2 | Consent UI, payload preview, budget display, encryption/sync UI; an **independent held-out privacy evaluation** | G1 |
| G3 | Production Supabase migration plus Vercel variables; **still synthetic data only**; production verification | owner setup §6.2; approval |
| G4 | Gemini paid tier enabled by the owner, with a budget alert; `MONEYBHAI_AI_PROVIDER_DATA_TERMS=paid-no-training`; owner-only personal-data AI with preview and consent; review of the first real payload previews on the device | owner decision §6.4; approval |
| G5 | Invited users | approval |

## 6. Owner setup — one consolidated checklist (do it once, together)

Enter secret values only in the Supabase, Vercel, Google and Claude-environment settings pages.
Never paste them into a conversation. Doing this setup enables nothing by itself.

### 6.1 Supabase — development project (needed for G1)

1. Go to <https://supabase.com/dashboard>, then New project:
   - name `moneybhai-dev`;
   - a strong database password, stored in your password manager;
   - region: the same as production (below).
2. **Authentication → Sign In / Providers:**
   - Email: enabled;
   - **"Allow new users to sign up": OFF** (invite-only);
   - "Confirm email": ON;
   - optional: OTP expiry of 10 minutes.
3. **Authentication → URL Configuration:**
   - Site URL `http://localhost:3000`;
   - Redirect URLs `http://localhost:3000/**`.
4. **Project Settings → API Keys:** note the **Project URL**, the **publishable** key and the
   **secret** key.
   - If the project offers "JWT signing keys", keep or rotate to the **asymmetric (ECC P-256)**
     signing key. MoneyBhai verifies tokens with the project's public JWKS.
5. **Authentication → Users → Invite user:** invite your own address.

### 6.2 Supabase — production project (needed for G3)

Repeat §6.1 with these differences:
- name `moneybhai-prod`;
- **region:** choose by where users live. For Australia, `ap-southeast-2` (Sydney); for Europe,
  `eu-central-1`. Data-residency is your decision.
- Site URL `https://money-bhai.vercel.app`; Redirect URLs `https://money-bhai.vercel.app/**`.
  Add Preview URLs only if Preview should ever sign in. Recommendation: **no**.
- **Authentication → Emails → SMTP Settings:** configure a custom sender. Supabase's built-in
  sender is rate-limited and meant for testing. Two options:
  - Resend: create an account, verify a domain you own (DNS TXT/MX records), then enter host
    `smtp.resend.com`, port 465, user `resend` and the API key as password;
  - SES or Postmark, configured equivalently.

  Domain verification can take hours, so **start this first**.
- Optional: **Authentication → Multi-Factor:** enable TOTP for the owner account.

### 6.3 Claude cloud development environment (for G1 integration tests)

1. Add the **development** project's host (`<ref>.supabase.co`) to the environment's allowed
   network hosts.
2. Save the development **secret** key as a network secret for that host, the same way as the
   Gemini key. Production keys are never added here.

### 6.4 Gemini provider (decision for G4 only)

- **Current:** the free tier. Its terms allow Google to use content to improve products, so it is
  **not eligible** for personal data. Synthetic evaluations remain fine.
- **For personal data:** in Google AI Studio or Cloud Console, enable billing on the project that
  owns the API key (paid tier), and set a **budget alert** (for example USD 5 per month, with alerts
  at 50%, 90% and 100%). Then, in Vercel Production, set
  `MONEYBHAI_AI_PROVIDER_DATA_TERMS=paid-no-training`, `MONEYBHAI_AI_MODE=private` and
  `MONEYBHAI_AI_PRIVATE_DATA_ALLOWED=true`. Only do this at G4, after approval.
- The application-side limit stays **USD 5 per profile per year**, enforced by the database
  (`ai_budget_limits`, maximum 5,000,000 micro-USD).

### 6.5 Vercel — Production environment variables (G3; Preview stays without secrets)

| Variable | Value | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | production Project URL | public |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | production publishable key | public; row-level security protects data |
| `SUPABASE_SECRET_KEY` | production secret key | **server only**, never `NEXT_PUBLIC_` |
| `MONEYBHAI_AI_PRICE_INPUT_PER_MTOK` | `0.25` (the model's list price at the time) | used for reservations |
| `MONEYBHAI_AI_PRICE_OUTPUT_PER_MTOK` | `1.50` | thinking tokens are included |
| `MONEYBHAI_AI_PROVIDER_DATA_TERMS` | *(empty until G4)* | `paid-no-training` only after enabling the paid tier |
| `MONEYBHAI_AI_MODE` / `MONEYBHAI_AI_PRIVATE_DATA_ALLOWED` | keep `demo` / `false` until G4 | |

The existing `GEMINI_API_KEY`, `GEMINI_MODEL`, `MONEYBHAI_AI_PROVIDER` and
`MONEYBHAI_AI_ACCESS_CODE` stay as they are.

### 6.6 Decisions only you can make

1. Supabase region(s) and data residency.
2. The custom SMTP provider and sending domain.
3. Whether and when to enable the Gemini paid tier for personal data (G4).
4. The invited-user list for the private release (G5).
5. The recovery policy. Recommended: a printable recovery key only, with **no escrow**. If both
   the passphrase and the recovery key are lost, the synced copy cannot be decrypted by anyone;
   local copies are unaffected.

## 7. Parallel work (Packages B–E)

| Can start now (no credentials) | Needs development Supabase (G1) | Needs approval |
|---|---|---|
| B4 consent and preview UI (against the model) | B2 auth wiring and invite flow | G3 production migration |
| B10/B11 encryption and sync UI (locally, against the PGlite schema) | B5 wiring into `/api/ai` (flagged) | G4 personal-data AI |
| Privacy: an independent held-out corpus, plus the own-account fix with a fresh held-out set | End-to-end tests with real Supabase auth | G5 invited users |
| **Package C** (five-page navigation and Copilot shell, the UX observations in §3.1) | | |
| **Package D** (analytics, category budgets) and **Package E** (custom workbook updates), on separate branches, with no personal-data AI until G4 | | |

## 8. Package B acceptance criteria (proposed)

- **Privacy:** 100% of people and identifiers masked on an independent held-out corpus; residual
  scan refusals tested; the owner has reviewed payload previews on real data, locally.
- **Authorisation:** row-level security tests pass against the real Supabase project; a non-member
  cannot read or spend for a profile; viewers cannot spend.
- **Consent:** no request without a current consent; revocation is effective on the next request.
- **Budget:** atomic reservation (concurrent requests cannot exceed USD 5); settlement equals
  provider usage; the user can see the spend.
- **Encryption:** a snapshot from one device opens on a second device with the passphrase and with
  the recovery key; tampered, replayed or rolled-back copies are refused; the server holds only
  ciphertext.
- **Regression:** all existing tests pass and the synthetic evaluations are unchanged.

## 9. Seven-day risks

1. **External setup latency:** SMTP domain verification and Gemini billing can take hours to
   days. Do §6.1, §6.2 (SMTP) and §6.3 first.
2. **Name detection on real data:** the synthetic results are strong, but real descriptions vary.
   The payload preview and owner-provided names are the safety net; an independent held-out
   corpus is required before G4.
3. **Encrypted sync UI and conflict handling** is the largest remaining piece. The plan delivers
   full-snapshot sync with user-chosen conflict resolution; per-month merging is a later
   refinement, not a reduction.
4. **Supabase JWT signing keys:** older projects use a shared secret (HS256). MoneyBhai expects the
   asymmetric JWKS; switch the project to asymmetric signing keys (§6.1 step 4).
