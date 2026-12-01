/**
 * Package B — the browser's cloud client: Supabase Auth (invite-only e-mail codes) and PostgREST, with the
 * public project URL and publishable key from /api/cloud/config. Every data request carries the user's own
 * access token, so row-level security decides what is visible. The secret key is never in the browser.
 *
 * What is ever sent here: the profile alias the user chooses, consent records, and CIPHERTEXT snapshots with
 * their wrapped key envelope. Never plaintext records, the passphrase, the recovery key or an unwrapped key.
 */
import type { DataCategory } from "@/lib/consent";
import type { EncryptedSnapshot, KeyEnvelope } from "@/lib/crypto/envelope";

export interface CloudConfig { url: string; publishableKey: string }
export interface Session { accessToken: string; refreshToken: string; expiresAt: number; userId: string; email: string | null }

export async function loadCloudConfig(fetcher: typeof fetch = fetch): Promise<CloudConfig | null> {
  try {
    const r = await fetcher("/api/cloud/config", { cache: "no-store" });
    const j = (await r.json()) as { configured: boolean; url?: string; publishableKey?: string };
    return j.configured && j.url && j.publishableKey ? { url: j.url, publishableKey: j.publishableKey } : null;
  } catch {
    return null;
  }
}

const SESSION_KEY = "moneybhai.cloud.session";
export const storedSession = (): Session | null => {
  try {
    const s = JSON.parse(globalThis.localStorage?.getItem(SESSION_KEY) ?? "null") as Session | null;
    return s && typeof s.accessToken === "string" ? s : null;
  } catch {
    return null;
  }
};
const storeSession = (s: Session | null) => {
  try {
    if (s) globalThis.localStorage?.setItem(SESSION_KEY, JSON.stringify(s));
    else globalThis.localStorage?.removeItem(SESSION_KEY);
  } catch {
    /* storage unavailable: session lives in memory only */
  }
};

export class CloudError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface RemoteSnapshot { version: number; snapshot: EncryptedSnapshot; envelope: KeyEnvelope; createdAt: string; deviceId: string }
export interface CloudProfile { id: string; alias: string; createdAt: string }
export interface RemoteConsent { id: string; provider: string; operations: string[]; dataCategories: DataCategory[]; policyVersion: number; grantedAt: string; revokedAt: string | null }

export class CloudClient {
  session: Session | null;
  constructor(readonly config: CloudConfig, private readonly fetcher: typeof fetch = (...a) => fetch(...a), session: Session | null = storedSession()) {
    this.session = session;
  }

  private async call<T>(path: string, init: RequestInit & { auth?: boolean } = {}): Promise<T> {
    const headers: Record<string, string> = { apikey: this.config.publishableKey, "content-type": "application/json", ...((init.headers as Record<string, string>) ?? {}) };
    if (init.auth !== false) {
      const s = await this.freshSession();
      if (!s) throw new CloudError("Please sign in.", 401);
      headers.authorization = `Bearer ${s.accessToken}`;
    }
    const res = await this.fetcher(`${this.config.url}${path}`, { ...init, headers });
    const text = await res.text();
    if (!res.ok) throw new CloudError(res.status === 401 ? "Your session has ended; please sign in again." : `The cloud service refused the request (${res.status}).`, res.status);
    return (text ? JSON.parse(text) : null) as T;
  }

  // --- Auth (invite-only: new users cannot sign up) ---
  async sendCode(email: string) {
    await this.call("/auth/v1/otp", { method: "POST", auth: false, body: JSON.stringify({ email, create_user: false }) });
  }
  async verifyCode(email: string, code: string): Promise<Session> {
    const r = await this.call<{ access_token: string; refresh_token: string; expires_in: number; user: { id: string; email?: string } }>("/auth/v1/verify", { method: "POST", auth: false, body: JSON.stringify({ type: "email", email, token: code }) });
    return this.setSession({ accessToken: r.access_token, refreshToken: r.refresh_token, expiresAt: Date.now() + r.expires_in * 1000, userId: r.user.id, email: r.user.email ?? email });
  }
  private setSession(s: Session | null) {
    this.session = s;
    storeSession(s);
    return s as Session;
  }
  /** The current session, refreshed when it expires within a minute; null when signed out or the refresh fails. */
  async freshSession(): Promise<Session | null> {
    const s = this.session;
    if (!s) return null;
    if (s.expiresAt - Date.now() > 60_000) return s;
    try {
      const r = await this.call<{ access_token: string; refresh_token: string; expires_in: number; user: { id: string; email?: string } }>("/auth/v1/token?grant_type=refresh_token", { method: "POST", auth: false, body: JSON.stringify({ refresh_token: s.refreshToken }) });
      return this.setSession({ accessToken: r.access_token, refreshToken: r.refresh_token, expiresAt: Date.now() + r.expires_in * 1000, userId: r.user.id, email: r.user.email ?? s.email });
    } catch {
      this.setSession(null);
      return null;
    }
  }
  async signOut() {
    try {
      if (this.session) await this.call("/auth/v1/logout", { method: "POST" });
    } finally {
      this.setSession(null);
    }
  }

  // --- Profiles ---
  async createProfile(alias: string): Promise<CloudProfile> {
    const s = await this.freshSession();
    const rows = await this.call<{ id: string; alias: string; created_at: string }[]>("/rest/v1/profiles", { method: "POST", headers: { prefer: "return=representation" }, body: JSON.stringify({ owner_id: s?.userId, alias }) });
    return { id: rows[0].id, alias: rows[0].alias, createdAt: rows[0].created_at };
  }
  async listProfiles(): Promise<CloudProfile[]> {
    const rows = await this.call<{ id: string; alias: string; created_at: string }[]>("/rest/v1/profiles?select=id,alias,created_at&order=created_at.asc");
    return rows.map((r) => ({ id: r.id, alias: r.alias, createdAt: r.created_at }));
  }

  // --- Encrypted snapshots ---
  async latestSnapshot(profileId: string): Promise<RemoteSnapshot | null> {
    const rows = await this.call<{ version: number; format: string; ciphertext: string; iv: string; key_envelope: KeyEnvelope; device_id: string; created_at: string }[]>(`/rest/v1/encrypted_snapshots?profile_id=eq.${encodeURIComponent(profileId)}&select=version,format,ciphertext,iv,key_envelope,device_id,created_at&order=version.desc&limit=1`);
    const r = rows[0];
    if (!r) return null;
    return { version: Number(r.version), envelope: r.key_envelope, createdAt: r.created_at, deviceId: r.device_id, snapshot: { format: r.format as EncryptedSnapshot["format"], profileId, version: Number(r.version), keyId: r.key_envelope.keyId, deviceId: r.device_id, iv: r.iv, ciphertext: r.ciphertext } };
  }
  async putSnapshot(profileId: string, expectedVersion: number, snap: EncryptedSnapshot, envelope: KeyEnvelope): Promise<{ ok: true; version: number } | { ok: false; latest: number }> {
    const r = await this.call<{ ok: boolean; version?: number; latest?: number }>("/rest/v1/rpc/put_encrypted_snapshot", { method: "POST", body: JSON.stringify({ p_profile: profileId, p_expected_version: expectedVersion, p_format: snap.format, p_ciphertext: snap.ciphertext, p_iv: snap.iv, p_key_envelope: envelope, p_device: snap.deviceId }) });
    return r.ok ? { ok: true, version: Number(r.version) } : { ok: false, latest: Number(r.latest) };
  }

  // --- Consent ---
  async consents(profileId: string): Promise<RemoteConsent[]> {
    const rows = await this.call<{ id: string; provider: string; operations: string[]; data_categories: DataCategory[]; policy_version: number; granted_at: string; revoked_at: string | null }[]>(`/rest/v1/ai_consents?profile_id=eq.${encodeURIComponent(profileId)}&select=id,provider,operations,data_categories,policy_version,granted_at,revoked_at&order=granted_at.desc`);
    return rows.map((r) => ({ id: r.id, provider: r.provider, operations: r.operations, dataCategories: r.data_categories, policyVersion: r.policy_version, grantedAt: r.granted_at, revokedAt: r.revoked_at }));
  }
  async grantConsent(profileId: string, c: { provider: string; operations: string[]; dataCategories: DataCategory[]; policyVersion: number }) {
    const s = await this.freshSession();
    await this.call("/rest/v1/ai_consents", { method: "POST", headers: { prefer: "return=minimal" }, body: JSON.stringify({ profile_id: profileId, granted_by: s?.userId, provider: c.provider, operations: c.operations, data_categories: c.dataCategories, policy_version: c.policyVersion }) });
  }
  async revokeConsent(consentId: string) {
    await this.call("/rest/v1/rpc/revoke_ai_consent", { method: "POST", body: JSON.stringify({ p_consent: consentId }) });
  }

  /** Profile-specific AI authorisation from the MoneyBhai server (read-only). */
  async authorization(profileId: string, fetcher: typeof fetch = fetch) {
    const s = await this.freshSession();
    const r = await fetcher(`/api/ai/authorization?profile=${encodeURIComponent(profileId)}`, { headers: s ? { authorization: `Bearer ${s.accessToken}` } : {} });
    return (await r.json()) as ProfileAuthorization;
  }
}

export interface ProfileAuthorization {
  personalAiEnabled: boolean;
  providerEligible: boolean;
  providerReason: string | null;
  accountsConfigured: boolean;
  signedIn: boolean;
  role: "owner" | "member" | "viewer" | null;
  consents: { operation: string; consent: { allowed: boolean; reason?: string } }[];
  budget: { usedMicroUsd: number; limitMicroUsd: number; year: number } | null;
}
