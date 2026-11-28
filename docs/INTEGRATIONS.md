# Integrations

**All external integrations are deferred to v2.0** (see RELEASE_SCOPE.md). Only Vercel hosting is in v1.0. Nothing in the app contacts external
services. This page records the plan and the setup steps that will be needed,
so nothing is configured by surprise.

| Integration | Phase | Free tier | Status |
|---|---|---|---|
| Supabase (Auth, Postgres, RLS, Cron) | 3 | Supabase Free | ⬜ Not configured |
| Gmail API, send-only scope (`gmail.send`) | 3 | Free with a Google Cloud project | ⬜ |
| Google Calendar API (app-managed calendar) | 3 | Free | ⬜ |
| Vercel hosting | 4 (an early demo may come after Phase 2) | Hobby, non-commercial | ⬜ |
| Generative AI provider | Optional | Only if a free, privacy-appropriate option is approved | ⬜ Not planned by default |
| Web Push (VAPID) | Later | Free | ⬜ |

## Planned setup — not started

1. **Supabase:** the owner creates a free project. Claude requests network access to that exact project host and asks for keys through the secure credential form (never in chat). Migrations follow DATABASE_SCHEMA.md, and RLS isolation tests run before any real data.
2. **Google Cloud:** the owner creates a free project and an OAuth consent screen in testing mode (up to 100 test users; refresh tokens for test-mode apps expire after 7 days, so reconnection must be handled). Scopes: `gmail.send` and `calendar.app.created` only.
3. **Delivery verification:** an integration is reported as working only after an authorised live test delivery has succeeded. Until then the app shows clearly labelled previews.

Environment variable names are reserved in `.env.example` (placeholders only).
