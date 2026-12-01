/**
 * Package B — the Supabase migration (supabase/migrations/…_package_b_foundation.sql) executed in an
 * in-process Postgres (PGlite) with a minimal stand-in for Supabase auth and roles. Verifies row-level
 * security (independent profile authorisation), consent revocation, the atomic budget functions and the
 * encrypted-snapshot compare-and-swap — offline, with no Supabase project and no credentials.
 */
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { asService, asUser, supabaseLike } from "./support/pglite-supabase";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";
const req = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let db: PGlite;
let profileA: string;

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
const fails = async (p: Promise<unknown>) => p.then(() => false, () => true);

beforeAll(async () => {
  db = await supabaseLike();
  await db.query("insert into auth.users (id) values ($1), ($2), ($3)", [A, B, C]);
  profileA = await asUser(db, A, async () => (await rows<{ id: string }>("insert into public.profiles (owner_id, alias) values ($1, 'Household') returning id", [A]))[0].id);
}, 60_000);

describe("independent profile authorisation (row-level security)", () => {
  it("the creator becomes the owner; other users cannot see the profile", async () => {
    expect(await asUser(db, A, () => rows("select role from public.profile_members where profile_id = $1", [profileA]))).toEqual([{ role: "owner" }]);
    expect(await asUser(db, B, () => rows("select id from public.profiles"))).toEqual([]);
    expect(await asUser(db, B, () => rows("select * from public.profile_members"))).toEqual([]);
  });

  it("a non-owner cannot add members or make anyone owner; the owner can invite a member", async () => {
    expect(await asUser(db, B, () => fails(db.query("insert into public.profile_members (profile_id, user_id, role) values ($1, $2, 'member')", [profileA, B])))).toBe(true);
    expect(await asUser(db, A, () => fails(db.query("insert into public.profile_members (profile_id, user_id, role) values ($1, $2, 'owner')", [profileA, B])))).toBe(true);
    await asUser(db, A, () => db.query("insert into public.profile_members (profile_id, user_id, role) values ($1, $2, 'member')", [profileA, B]));
    expect(await asUser(db, B, () => rows("select alias from public.profiles"))).toEqual([{ alias: "Household" }]);
    expect(await asUser(db, C, () => rows("select alias from public.profiles"))).toEqual([]);
  });

  it("a user cannot create a profile for someone else", async () => {
    expect(await asUser(db, C, () => fails(db.query("insert into public.profiles (owner_id, alias) values ($1, 'X')", [A])))).toBe(true);
  });
});

describe("revocable consent", () => {
  it("a member grants consent in their own name only; a non-member cannot see or revoke it; a member can revoke", async () => {
    const id = await asUser(db, A, async () => (await rows<{ id: string }>("insert into public.ai_consents (profile_id, granted_by, provider, operations, data_categories, policy_version) values ($1, $2, 'gemini', '{classify_transactions}', '{sanitised_descriptions,amounts}', 1) returning id", [profileA, A]))[0].id);
    expect(await asUser(db, A, () => fails(db.query("insert into public.ai_consents (profile_id, granted_by, provider, operations, data_categories, policy_version) values ($1, $2, 'gemini', '{x}', '{y}', 1)", [profileA, B])))).toBe(true);
    expect(await asUser(db, C, () => rows("select id from public.ai_consents"))).toEqual([]);
    expect(await asUser(db, C, () => fails(db.query("select public.revoke_ai_consent($1)", [id])))).toBe(true);
    await asUser(db, B, () => db.query("select public.revoke_ai_consent($1)", [id]));
    const [row] = await rows<{ revoked_by: string | null }>("select revoked_by from public.ai_consents where id = $1", [id]);
    expect(row.revoked_by).toBe(B);
  });
});

describe("durable annual budget (USD 5 = 5,000,000 micro-USD per profile per year)", () => {
  const reserve = (user: string, request: string, amount: number, year = 2026) =>
    asService(db, async () => (await rows<{ r: Record<string, unknown> }>("select public.reserve_ai_budget($1, $2, $3, 'classify_transactions', $4, $5) as r", [profileA, user, request, amount, year]))[0].r);

  it("only the server's service role can reserve; the browser role cannot call the budget functions or write the ledger", async () => {
    expect(await asUser(db, A, () => fails(db.query("select public.reserve_ai_budget($1, $2, $3, 'x', 1, 2026)", [profileA, A, req(99)])))).toBe(true);
    expect(await asUser(db, A, () => fails(db.query("insert into public.ai_budget_reservations (request_id, profile_id, user_id, budget_year, operation, reserved_micro_usd) values ($1, $2, $3, 2026, 'x', 1)", [req(98), profileA, A])))).toBe(true);
    expect(await asUser(db, A, () => fails(db.query("insert into public.ai_request_log (request_id, profile_id, operation, provider, outcome) values ($1, $2, 'x', 'gemini', 'ok')", [req(97), profileA])))).toBe(true);
  });

  it("reservations stop at the limit; settlement frees the unused part; requests are idempotent; years are separate; non-members are refused", async () => {
    expect(await reserve(A, req(1), 3_000_000)).toMatchObject({ ok: true, used_micro_usd: 3_000_000 });
    expect(await reserve(A, req(2), 2_500_000)).toMatchObject({ ok: false, reason: "budget_exhausted", used_micro_usd: 3_000_000, limit_micro_usd: 5_000_000 });
    expect(await asService(db, async () => (await rows<{ r: unknown }>("select public.settle_ai_budget($1, 1000000) as r", [req(1)]))[0].r)).toMatchObject({ ok: true, overrun: false });
    expect(await reserve(B, req(3), 2_500_000)).toMatchObject({ ok: true, used_micro_usd: 3_500_000 });
    expect(await reserve(B, req(3), 2_500_000)).toMatchObject({ ok: true, reason: "duplicate_request" });
    expect(await asService(db, async () => (await rows<{ u: string }>("select public.ai_budget_used($1, 2026) as u", [profileA]))[0].u)).toBe(3_500_000);
    await asService(db, () => db.query("select public.release_ai_budget($1)", [req(3)]));
    expect(await asService(db, async () => (await rows<{ u: string }>("select public.ai_budget_used($1, 2026) as u", [profileA]))[0].u)).toBe(1_000_000);
    expect(await reserve(A, req(4), 5_000_000, 2027)).toMatchObject({ ok: true });
    expect(await reserve(C, req(5), 1)).toMatchObject({ ok: false, reason: "not_a_member" });
    // A settled request cannot be settled again with a different amount.
    expect(await asService(db, async () => (await rows<{ r: unknown }>("select public.settle_ai_budget($1, 5) as r", [req(1)]))[0].r)).toMatchObject({ ok: false, reason: "already_closed" });
  });

  it("an interrupted settlement is swept at the RESERVED amount (never released), and only by the server", async () => {
    expect(await reserve(A, req(6), 400_000)).toMatchObject({ ok: true });
    await db.query("update public.ai_budget_reservations set created_at = now() - interval '2 hours' where request_id = $1", [req(6)]);
    expect(await asUser(db, A, () => fails(db.query("select public.settle_stale_ai_reservations()")))).toBe(true);
    expect(await asService(db, async () => (await rows<{ n: number }>("select public.settle_stale_ai_reservations() as n"))[0].n)).toBe(1);
    expect((await rows<{ status: string; actual_micro_usd: string }>("select status, actual_micro_usd from public.ai_budget_reservations where request_id = $1", [req(6)]))[0]).toEqual({ status: "settled", actual_micro_usd: 400_000 });
  });

  it("members can read their spending; others cannot", async () => {
    expect((await asUser(db, B, () => rows("select request_id from public.ai_budget_reservations"))).length).toBeGreaterThan(0);
    expect(await asUser(db, C, () => rows("select request_id from public.ai_budget_reservations"))).toEqual([]);
  });
});

describe("encrypted snapshots: ciphertext only, compare-and-swap versions", () => {
  const put = (user: string, expected: number) =>
    asUser(db, user, async () => (await rows<{ r: Record<string, unknown> }>("select public.put_encrypted_snapshot($1, $2, 'moneybhai-snapshot/1', 'Y2lwaGVydGV4dA', 'aXYtMTIzNDU2Nzg5MDEy', '{\"v\":1}'::jsonb, 'device-1') as r", [profileA, expected]))[0].r);

  it("first upload is version 1; a stale upload is refused with the latest version; members only; no direct inserts", async () => {
    expect(await put(A, 0)).toMatchObject({ ok: true, version: 1 });
    expect(await put(B, 0)).toMatchObject({ ok: false, reason: "version_conflict", latest: 1 });
    expect(await put(B, 1)).toMatchObject({ ok: true, version: 2 });
    expect(await asUser(db, C, () => fails(put(C, 2)))).toBe(true);
    expect(await asUser(db, A, () => fails(db.query("insert into public.encrypted_snapshots (profile_id, version, format, ciphertext, iv, key_envelope, device_id, created_by) values ($1, 9, 'moneybhai-snapshot/1', 'x', 'aXYtMTIzNDU2Nzg5MDEy', '{}', 'd', $2)", [profileA, A])))).toBe(true);
    expect(await asUser(db, C, () => rows("select version from public.encrypted_snapshots"))).toEqual([]);
  });
});
