/**
 * A small in-memory stand-in for the Supabase endpoints MoneyBhai's browser client uses (Auth e-mail codes,
 * PostgREST reads/inserts and the snapshot/consent RPCs), with membership-based visibility like the real
 * row-level security. Used as a `fetch` in unit tests and as a Playwright route handler in e2e tests, so two
 * isolated browser contexts can share one "cloud". Test-only; the real behaviour is verified against the
 * migration in tests/supabase-foundation.test.ts (PGlite) and, at G1, against the development project.
 */
export const FAKE_SUPABASE_URL = "https://fake-project.supabase.co";
export const FAKE_PUBLISHABLE_KEY = "sb_publishable_fake";
export const FAKE_OTP = "123456";

interface Snapshot { profile_id: string; version: number; format: string; ciphertext: string; iv: string; key_envelope: unknown; device_id: string; created_by: string; created_at: string }

export class FakeSupabase {
  users = new Map<string, string>(); // email → user id
  tokens = new Map<string, string>(); // access token → user id
  refresh = new Map<string, string>(); // refresh token → user id
  profiles: { id: string; owner_id: string; alias: string; created_at: string }[] = [];
  members: { profile_id: string; user_id: string; role: string }[] = [];
  consents: { id: string; profile_id: string; granted_by: string; provider: string; operations: string[]; data_categories: string[]; policy_version: number; granted_at: string; revoked_at: string | null }[] = [];
  snapshots: Snapshot[] = [];
  /** Every request body seen (to assert that no plaintext ever reaches the cloud). */
  seenBodies: string[] = [];
  offline = false;
  private n = 0;
  private id = () => `00000000-0000-4000-8000-${String(++this.n).padStart(12, "0")}`;

  invite(email: string) {
    if (!this.users.has(email)) this.users.set(email, this.id());
    return this.users.get(email)!;
  }

  private session(userId: string, email: string) {
    const access = `fake-access-${userId}-${++this.n}`;
    const refresh = `fake-refresh-${userId}-${++this.n}`;
    this.tokens.set(access, userId);
    this.refresh.set(refresh, userId);
    return { access_token: access, refresh_token: refresh, expires_in: 3600, user: { id: userId, email } };
  }

  private member(profileId: string, userId: string) {
    return this.members.some((m) => m.profile_id === profileId && m.user_id === userId);
  }

  handle(method: string, rawUrl: string, headers: Record<string, string>, body: string | null): { status: number; body: unknown } {
    if (this.offline) return { status: 503, body: { message: "offline" } };
    if (body) this.seenBodies.push(body);
    const url = new URL(rawUrl);
    if (headers.apikey !== FAKE_PUBLISHABLE_KEY) return { status: 401, body: { message: "bad apikey" } };
    const json = body ? JSON.parse(body) : {};
    const path = url.pathname;
    if (path === "/auth/v1/otp") return this.users.has(json.email) ? { status: 200, body: {} } : { status: 422, body: { message: "Signups not allowed for otp" } };
    if (path === "/auth/v1/verify") {
      const uid = this.users.get(json.email);
      return uid && json.token === FAKE_OTP ? { status: 200, body: this.session(uid, json.email) } : { status: 403, body: { message: "Token has expired or is invalid" } };
    }
    if (path === "/auth/v1/token") {
      const uid = this.refresh.get(json.refresh_token);
      if (!uid) return { status: 400, body: { message: "Invalid Refresh Token" } };
      this.refresh.delete(json.refresh_token);
      const email = [...this.users].find(([, v]) => v === uid)![0];
      return { status: 200, body: this.session(uid, email) };
    }
    const uid = this.tokens.get((headers.authorization ?? "").replace(/^Bearer /, ""));
    if (path === "/auth/v1/logout") {
      this.tokens.delete((headers.authorization ?? "").replace(/^Bearer /, ""));
      return { status: 204, body: null };
    }
    if (!uid) return { status: 401, body: { message: "JWT expired" } };
    const eq = (k: string) => url.searchParams.get(k)?.replace(/^eq\./, "") ?? null;

    if (path === "/rest/v1/profiles" && method === "POST") {
      if (json.owner_id !== uid) return { status: 403, body: { message: "new row violates row-level security policy" } };
      const p = { id: this.id(), owner_id: uid, alias: String(json.alias), created_at: new Date().toISOString() };
      this.profiles.push(p);
      this.members.push({ profile_id: p.id, user_id: uid, role: "owner" });
      return { status: 201, body: [p] };
    }
    if (path === "/rest/v1/profiles" && method === "GET") return { status: 200, body: this.profiles.filter((p) => this.member(p.id, uid)) };
    if (path === "/rest/v1/encrypted_snapshots" && method === "GET") {
      const pid = eq("profile_id")!;
      if (!this.member(pid, uid)) return { status: 200, body: [] };
      const rows = this.snapshots.filter((s) => s.profile_id === pid).sort((a, b) => b.version - a.version).slice(0, 1);
      return { status: 200, body: rows };
    }
    if (path === "/rest/v1/rpc/put_encrypted_snapshot") {
      if (!this.member(json.p_profile, uid)) return { status: 403, body: { message: "not allowed" } };
      const latest = Math.max(0, ...this.snapshots.filter((s) => s.profile_id === json.p_profile).map((s) => s.version));
      if (latest !== json.p_expected_version) return { status: 200, body: { ok: false, reason: "version_conflict", latest } };
      this.snapshots.push({ profile_id: json.p_profile, version: latest + 1, format: json.p_format, ciphertext: json.p_ciphertext, iv: json.p_iv, key_envelope: json.p_key_envelope, device_id: json.p_device, created_by: uid, created_at: new Date().toISOString() });
      return { status: 200, body: { ok: true, version: latest + 1 } };
    }
    if (path === "/rest/v1/ai_consents" && method === "GET") {
      const pid = eq("profile_id")!;
      return { status: 200, body: this.member(pid, uid) ? this.consents.filter((c) => c.profile_id === pid) : [] };
    }
    if (path === "/rest/v1/ai_consents" && method === "POST") {
      if (json.granted_by !== uid || !this.member(json.profile_id, uid)) return { status: 403, body: { message: "new row violates row-level security policy" } };
      this.consents.push({ id: this.id(), profile_id: json.profile_id, granted_by: uid, provider: json.provider, operations: json.operations, data_categories: json.data_categories, policy_version: json.policy_version, granted_at: new Date().toISOString(), revoked_at: null });
      return { status: 201, body: null };
    }
    if (path === "/rest/v1/rpc/revoke_ai_consent") {
      const c = this.consents.find((x) => x.id === json.p_consent);
      if (!c || !this.member(c.profile_id, uid)) return { status: 403, body: { message: "not allowed" } };
      c.revoked_at = new Date().toISOString();
      return { status: 200, body: null };
    }
    return { status: 404, body: { message: `fake: no route ${method} ${path}` } };
  }

  /** A fetch implementation for unit tests (absolute URLs to the fake project only). */
  asFetch(): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
      const r = this.handle(init?.method ?? "GET", url, headers, (init?.body as string) ?? null);
      return new Response(r.body === null ? null : JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
  }
}
