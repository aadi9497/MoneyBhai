/**
 * Server only — private-data grants: an in-process capability, not a token. Only the private gateway can issue
 * one (after every check); the runtime accepts personal data only with a grant that this module recognises,
 * for that exact operation and profile, once, within a minute. A browser, a request body, a cached result or
 * another endpoint cannot forge or replay it: grants are object identities held in a WeakMap.
 */
import type { GrantVerifier } from "../privacy";

const issued = new WeakMap<object, { operation: string; profileId: string; used: boolean; expiresAt: number }>();

export function issueGrant(operation: string, profileId: string, now: number = Date.now()): object {
  const grant = Object.freeze(Object.create(null) as object);
  issued.set(grant, { operation, profileId, used: false, expiresAt: now + 60_000 });
  return grant;
}

export const verifyGrant: GrantVerifier = (grant, operation, profileId) => {
  if (!grant || typeof grant !== "object") return false;
  const g = issued.get(grant);
  if (!g || g.used || g.operation !== operation || g.profileId !== profileId || Date.now() > g.expiresAt) return false;
  g.used = true;
  return true;
};
