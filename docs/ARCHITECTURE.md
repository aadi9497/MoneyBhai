# Architecture

## Overview

```
┌──────────────────────── User's device (browser) ────────────────────────┐
│ Original statement files ──► Papa Parse (Phase 1) / ExcelJS, PDF.js,     │
│ (never uploaded)             Tesseract.js (Phase 2, Web Workers)         │
│                                   │ DraftRow[] + SHA-256 fingerprint      │
│                                   ▼                                      │
│               Financial engine — pure TypeScript (src/lib/finance)       │
│   csv → normalise → classify (rule precedence) → reconcile → actions     │
│                                   │ ProfileState                          │
│            ┌──────────────────────┴───────────────────────┐              │
│   Demo mode: IndexedDB (synthetic only)     Private mode (Phase 3):      │
│                                             authenticated sync ──────────┼──► Supabase Postgres + RLS
│   Downloads: Excel / PDF / backups (Phase 2+) ──► user's own storage     │    (structured records only)
└──────────────────────────────────────────────────────────────────────────┘
                                   Supabase Cron + server worker (Phase 3) ──► Gmail (send-only), Calendar
```

## Stack (Phase 1, verified)

| Layer | Choice |
|---|---|
| Framework | Next.js 16.4 App Router, `cacheComponents` + partial prefetching, all routes static |
| UI | React 19.3, Tailwind CSS v4, hand-written accessible components in the shadcn/ui style (`src/components/ui`), Lucide icons, Geist font |
| Validation | Zod 4 (fixture manifest, acceptance expectations); engine guards in `actions.ts` |
| CSV | Papa Parse 5, in the browser |
| Money | Integer minor units; Intl for currency exponents and formatting; BigInt for allocation |
| Persistence | IndexedDB (demo only), with an in-memory fallback |
| Tests | Vitest 5 (unit + acceptance), Playwright 1.63 (desktop + Pixel 7 Chromium) |

Planned additions: Recharts and ExcelJS/jsPDF (Phase 2), Supabase JS and server routes (Phase 3).

## Engine design

The engine is a set of **pure functions over `ProfileState`** (`src/lib/finance/types.ts`).
State holds *facts* (source transactions, import batches) and *decisions*
(corrections, rules, resolutions, shared expenses, settlements, closures).
Everything else is derived on demand:

| Module | Responsibility |
|---|---|
| `csv.ts` | Parse CSV, detect header, suggest mapping, detect date-format ambiguity, convert rows to signed `DraftRow`s, running-balance check |
| `normalise.ts` | Merchant normalisation; spreadsheet formula neutralisation |
| `ids.ts` | Content-derived transaction IDs (FNV-1a 64) and SHA-256 file fingerprints |
| `classify.ts` | Classification with spec §11 precedence; every result carries a source and reason |
| `reconcile.ts` | Contributions per transaction, review issues, month status, totals, ledger entries, master ledger |
| `shared.ts` | Exact splits, receivables/payables, settlement status, reminder eligibility |
| `actions.ts` | Every state transition, with validation, closed-month locks and an audit event |
| `state.ts` | Synthetic demo profiles, saved mappings, sample statement list |

Approved months are stored as **immutable snapshots** (`ApprovalVersion.entries`).
Views of approved months read the snapshot, so later rules or settings never change them.

### Workflow module map (spec §25)

| Workflow | Module | Runs on | Logic type | Status |
|---|---|---|---|---|
| Statement extraction (CSV) | `csv.ts` | Device | Deterministic | ✅ Phase 1 |
| Financial data validation | `csv.ts`, `actions.ts`, `fixtures/schema.ts` | Device | Deterministic | ✅ |
| Transaction normalisation | `normalise.ts` | Device | Deterministic | ✅ |
| Transaction classification | `classify.ts` | Device (cloud in Phase 3) | Deterministic rules + learned merchant history; AI slot empty | ✅ |
| Duplicate detection | `actions.importStatement`, `reconcile` | Device | Deterministic | ✅ |
| Exception resolution | `reconcile` issues + `actions` | Device | Human decision | ✅ |
| Shared-expense management | `shared.ts`, `actions` | Device | Deterministic + human | ✅ |
| Reimbursement matching | `actions.applyReimbursement` | Device | Human-selected, validated | ✅ (manual match) |
| Monthly reconciliation | `reconcile.buildMonthView`, `actions.approveMonth` | Device | Deterministic + human approval | ✅ |
| Financial metric calculation | `reconcile.totalsFor` | Device | Deterministic | ✅ |
| Category recommendations, onboarding | — | Device | Rules | Phase 3 |
| Recurring bill detection | — | Cloud | Deterministic | Phase 3 |
| Excel / PDF report generation | — | Device + server | Deterministic | Phase 2 |
| Cloud synchronisation | — | Device ↔ Supabase | Deterministic | Phase 3 |
| Reminder scheduling, Gmail, Calendar | — | Cloud (Supabase Cron) | Deterministic | Phase 3 |
| Ask Bhai | — | Device/server | Structured intents; optional AI | Phase 2 |

## AI policy

No runtime AI provider is configured or required. The classifier's AI step
(precedence level 6) is an empty slot. A provider-independent interface will
be added only with explicit opt-in, data minimisation and synthetic-data
demonstrations. Heuristic matches are labelled by source, never shown as
probabilities.

## Security baseline (Phase 1)

- Security headers (`next.config.ts`): `nosniff`, `X-Frame-Options: DENY`, Referrer-Policy and Permissions-Policy.
- No server endpoints and no secrets. `.env.example` holds placeholders only.
- Uploaded files are treated as untrusted text: parsed, never executed. Size limit 5 MB, row limit 20,000.
- Repository hygiene tests block tracked `.env` files, common secret patterns and statement-upload code paths.
- Before private data (Phase 3): Content-Security-Policy, Supabase Auth, RLS isolation tests and server-side validation.

## Key decisions

| Decision | Reason |
|---|---|
| Engine is pure and UI-independent | The same functions run in tests, the UI, and later on the server — one source of truth for figures |
| Content-derived transaction IDs with an occurrence suffix | Re-imports are idempotent, and genuine identical rows stay distinct |
| Approved months stored as snapshots | Closed months cannot change silently; reopening creates a new version |
| One explicit page per screen instead of a catch-all route | Unknown URLs return a real 404 under `cacheComponents` |
| Hand-written components instead of the shadcn CLI | No external registry access needed; same accessible patterns |
| No Docker or local Postgres | The environment cannot reliably pull images; Supabase Free is used directly in Phase 3 |
