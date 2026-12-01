/**
 * A local, in-process Postgres (PGlite) with a minimal stand-in for Supabase's auth schema and roles,
 * so the Package B migration's tables, row-level security and functions can be tested offline.
 * auth.uid() reads `request.jwt.claim.sub`, as Supabase's does.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

export const MIGRATION = "supabase/migrations/20261201000000_package_b_foundation.sql";

export async function supabaseLike(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated, service_role;
    grant execute on function auth.uid() to anon, authenticated, service_role;
  `);
  await db.exec(readFileSync(MIGRATION, "utf8"));
  return db;
}

/** Runs `fn` as an authenticated Supabase user (RLS applies), then returns to the superuser. */
export async function asUser<T>(db: PGlite, userId: string, fn: () => Promise<T>): Promise<T> {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId]);
  await db.exec("set role authenticated");
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }
}

/** Runs `fn` as the server's service role (bypasses RLS; the only role allowed to reserve budget). */
export async function asService<T>(db: PGlite, fn: () => Promise<T>): Promise<T> {
  await db.exec("set role service_role");
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
  }
}
