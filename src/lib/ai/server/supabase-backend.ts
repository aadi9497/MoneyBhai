/**
 * Server only — the Supabase implementation of the private gateway's backend.
 *  - Tokens: verified with the project's public JWKS (asymmetric signing keys); issuer and audience checked.
 *  - Membership and consents: read with the USER's token, so row-level security applies (a user can only see
 *    their own profiles' rows).
 *  - Budget and the request log: SECURITY DEFINER functions / inserts with the server's secret key, which never
 *    leaves the server.
 * Returns null (personal-data AI unavailable) unless the project URL, publishable key and secret key are all set.
 */
import { supabaseKeys, verifyAccessToken } from "@/lib/auth/jwt";
import { supabaseLedger } from "@/lib/budget";
import type { ConsentRecord, DataCategory } from "@/lib/consent";
import type { PrivateBackend } from "./private-gate";

export interface SupabaseServerConfig { url: string; publishableKey: string; secretKey: string }

export function supabaseServerConfig(env: Record<string, string | undefined>): SupabaseServerConfig | null {
  const url = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/$/, "");
  const publishableKey = (env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "").trim();
  const secretKey = (env.SUPABASE_SECRET_KEY ?? "").trim();
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/.test(url) || !publishableKey || !secretKey) return null;
  return { url, publishableKey, secretKey };
}

export function supabaseBackend(cfg: SupabaseServerConfig, fetcher: typeof fetch = fetch): PrivateBackend & { budgetUsed(profileId: string, year: number): Promise<number> } {
  const keys = supabaseKeys(cfg.url);
  const asUser = (token: string) => ({ apikey: cfg.publishableKey, authorization: `Bearer ${token}` });
  const asServer = { apikey: cfg.secretKey, authorization: `Bearer ${cfg.secretKey}`, "content-type": "application/json" };
  const uuid = (s: string) => (/^[0-9a-f-]{36}$/.test(s) ? s : "00000000-0000-0000-0000-000000000000");
  return {
    verifyToken: (token) => verifyAccessToken(token, { projectUrl: cfg.url, keys }),
    async membership(profileId, userId, token) {
      const res = await fetcher(`${cfg.url}/rest/v1/profile_members?profile_id=eq.${uuid(profileId)}&user_id=eq.${uuid(userId)}&select=role`, { headers: asUser(token) });
      if (!res.ok) return null;
      const rows = (await res.json()) as { role: "owner" | "member" | "viewer" }[];
      return rows[0]?.role ?? null;
    },
    async consents(profileId, token) {
      const res = await fetcher(`${cfg.url}/rest/v1/ai_consents?profile_id=eq.${uuid(profileId)}&select=id,profile_id,granted_by,provider,operations,data_categories,policy_version,granted_at,revoked_at`, { headers: asUser(token) });
      if (!res.ok) return [];
      const rows = (await res.json()) as { id: string; profile_id: string; granted_by: string; provider: string; operations: string[]; data_categories: DataCategory[]; policy_version: number; granted_at: string; revoked_at: string | null }[];
      return rows.map((r): ConsentRecord => ({ id: r.id, profileId: r.profile_id, grantedBy: r.granted_by, provider: r.provider, operations: r.operations, dataCategories: r.data_categories, policyVersion: r.policy_version, grantedAt: r.granted_at, revokedAt: r.revoked_at }));
    },
    ledger: supabaseLedger({ url: cfg.url, secretKey: cfg.secretKey, fetch: fetcher }),
    async log(e) {
      await fetcher(`${cfg.url}/rest/v1/ai_request_log`, { method: "POST", headers: { ...asServer, prefer: "return=minimal" }, body: JSON.stringify({ request_id: e.requestId, profile_id: e.profileId, operation: e.operation, provider: e.provider, model: e.model, outcome: e.outcome.replace(/[^a-z_]/g, "_").slice(0, 40), input_tokens: e.inputTokens, output_tokens: e.outputTokens, cost_micro_usd: e.costMicroUsd, items: e.items }) });
    },
    async budgetUsed(profileId, year) {
      const res = await fetcher(`${cfg.url}/rest/v1/rpc/ai_budget_used`, { method: "POST", headers: asServer, body: JSON.stringify({ p_profile: uuid(profileId), p_year: year }) });
      return res.ok ? Number(await res.json()) : 0;
    },
  };
}
