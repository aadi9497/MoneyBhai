/**
 * GET /api/ai/authorization?profile=<cloud profile id> — profile-specific AI authorisation, separate from provider
 * connectivity: is personal-data AI eligible on this server, is the caller signed in, a member, has the profile
 * consented, and how much of its annual budget is used. Read-only: reserves nothing and calls no model.
 */
import { checkConsent } from "@/lib/consent";
import { providerEligibility } from "@/lib/ai/eligibility";
import { implementedPrivateOperations } from "@/lib/ai/private-operations";
import { sameOrigin } from "@/lib/ai/server/access";
import { supabaseBackend, supabaseServerConfig } from "@/lib/ai/server/supabase-backend";
import { ANNUAL_LIMIT_MICRO_USD, budgetYear } from "@/lib/budget";

const json = (payload: unknown) => Response.json(payload, { headers: { "cache-control": "no-store" } });

export async function GET(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: "cross-origin" }, { status: 403 });
  const profileId = new URL(request.url).searchParams.get("profile") ?? "";
  const eligibility = providerEligibility(process.env);
  const cfg = supabaseServerConfig(process.env);
  const base = { personalAiEnabled: false, providerEligible: eligibility.eligible, providerReason: eligibility.eligible ? null : eligibility.reason, accountsConfigured: Boolean(cfg) };
  if (!cfg) return json({ ...base, signedIn: false, role: null, consents: [], budget: null });
  const backend = supabaseBackend(cfg);
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "") || null;
  const auth = await backend.verifyToken(token);
  if (!auth.ok) return json({ ...base, signedIn: false, role: null, consents: [], budget: null });
  const role = /^[0-9a-f-]{36}$/.test(profileId) ? await backend.membership(profileId, auth.user.userId, token!) : null;
  if (!role) return json({ ...base, signedIn: true, role: null, consents: [], budget: null });
  const consents = await backend.consents(profileId, token!);
  const provider = eligibility.eligible ? eligibility.provider : (process.env.MONEYBHAI_AI_PROVIDER ?? "gemini");
  const ops = implementedPrivateOperations().map((o) => ({ operation: o.operation, consent: checkConsent(consents, { profileId, provider, operation: o.operation }) }));
  const used = await backend.budgetUsed(profileId, budgetYear(new Date()));
  return json({ ...base, personalAiEnabled: eligibility.eligible && role !== "viewer", signedIn: true, role, consents: ops, budget: { usedMicroUsd: used, limitMicroUsd: ANNUAL_LIMIT_MICRO_USD, year: budgetYear(new Date()) } });
}
