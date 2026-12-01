# Deployment

Production deploys from `main` (Vercel Git integration). Deploying and merging into `main` both need the owner's approval.

## Verification before any deployment

```bash
npm ci
npm run verify   # lint, typecheck, unit tests, production build, Playwright (desktop + mobile)
```

The build succeeds **without any environment variables**. Every page is
prerendered as static content. The only server function is the optional
`/api/ai` endpoint, which reports "Local mode — no external AI provider
configured" when nothing is set.

## Vercel Hobby (free) — steps for the owner

1. Sign in at vercel.com with **Continue with GitHub** (Hobby plan, no credit card).
2. **Add New → Project →** import `aadi9497/MoneyBhai`. The framework is detected as Next.js. Keep the default build command (`next build`) and output.
3. **Environment variables: none are required.** Leave them empty for a local-mode deployment.
4. Deploy. Every pull request gets its own preview URL. Production deploys from `main` only after the owner merges.
5. Check the deployment: open the `*.vercel.app` URL. The top bar should show "Local mode — no external AI provider configured". Run **Explore Demo** to approval; the demo figures are in the README. Then download the Excel and PDF from the Overview.

### Optional: live AI for the synthetic demo

Set these in **Project → Settings → Environment Variables**. They are server-only, never `NEXT_PUBLIC_`, and never committed. Then redeploy (no code change is needed):

| Variable | Value |
|---|---|
| `MONEYBHAI_AI_PROVIDER` | `gemini` |
| `GEMINI_API_KEY` | a Google AI Studio key (free tier) |
| `MONEYBHAI_AI_ACCESS_CODE` | a long random string. Without it, **no request can use the key**. Visitors who don't have it get local mode. |
| `GEMINI_MODEL` | optional (default `gemini-3.1-flash-lite`) |
| `MONEYBHAI_AI_TIMEOUT_MS`, `MONEYBHAI_AI_REQUESTS_PER_MINUTE` | optional limits |

Redeploy after adding or changing variables: they apply only to new deployments.
Then open Settings → AI assistance, enter the access code and press **Test AI
connection**. It shows "Live AI verified" only after a real model reply passes
the checks.

**Preview deployments:**
- Leave the AI variables unset for Preview, so preview URLs run in local mode and cannot spend quota.
- If you want previews to use AI, give them a separate key and access code.

Leave `MONEYBHAI_AI_MODE` empty (it defaults to `demo`) and leave
`MONEYBHAI_AI_PRIVATE_DATA_ALLOWED` unset. The app sends only the approved
synthetic demo dataset to a model. It has no way to send your private records
in this release. To use live AI in the demo, enter the access code in
**Settings → AI assistance**. It is kept in that tab's memory only.

### Limits of the Hobby plan

The plan is for personal, non-commercial use. Records live in each visitor's
browser (IndexedDB) and are not shared or synced between devices. Use
**Settings → Download backup** to move them.
