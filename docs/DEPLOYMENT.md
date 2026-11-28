# Deployment

**Not deployed yet.** Phase 1 runs locally and in CI-style checks inside Claude Code cloud.

## Current verification (Phase 1)

```bash
npm ci
npm run verify   # lint, typecheck, unit tests, production build, Playwright (desktop + mobile)
```

All routes are statically pre-rendered. There are no server functions and no
environment variables.

## Planned: Vercel Hobby (free)

1. The owner signs in at vercel.com with **Continue with GitHub** (Hobby plan, no credit card).
2. **Add New → Project →** import `aadi9497/MoneyBhai`. Framework: Next.js (auto-detected). No environment variables are needed for the synthetic demo.
3. Deploy from `main` after the PR is merged. Every PR gets a preview URL automatically.
4. Verify: open the `*.vercel.app` URL, load sample statements, and repeat the acceptance check in the README.

The Hobby plan is for personal, non-commercial use. Phase 3 will add Supabase
environment variables through Vercel's encrypted settings, never in the
repository.
