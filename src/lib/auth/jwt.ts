/**
 * Package B — verification of Supabase access tokens on the server (jose; no custom cryptography).
 *
 * Supabase signs access tokens with the project's asymmetric signing key (published as a JWKS at
 * `<project>/auth/v1/.well-known/jwks.json`). The issuer, the audience ("authenticated"), the expiry and
 * the signature are all checked; the user id is the `sub` claim. A token for another project, an expired
 * token, an anonymous role or an unsigned token is refused.
 */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export interface VerifiedUser {
  userId: string;
  email: string | null;
  /** Authenticator assurance level ("aal1" password/OTP, "aal2" with MFA). */
  aal: string | null;
}

export type VerifyResult = { ok: true; user: VerifiedUser } | { ok: false; reason: "missing_token" | "invalid_token" | "wrong_audience_or_issuer" | "expired" | "not_a_user" };

export function supabaseKeys(projectUrl: string): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(`${projectUrl.replace(/\/$/, "")}/auth/v1/.well-known/jwks.json`));
}

export async function verifyAccessToken(token: string | null | undefined, opts: { projectUrl: string; keys: JWTVerifyGetKey; now?: Date }): Promise<VerifyResult> {
  if (!token) return { ok: false, reason: "missing_token" };
  try {
    const { payload } = await jwtVerify(token, opts.keys, {
      issuer: `${opts.projectUrl.replace(/\/$/, "")}/auth/v1`,
      audience: "authenticated",
      algorithms: ["ES256", "RS256", "EdDSA"],
      currentDate: opts.now,
    });
    if (payload.role !== "authenticated" || typeof payload.sub !== "string" || !payload.sub) return { ok: false, reason: "not_a_user" };
    return { ok: true, user: { userId: payload.sub, email: typeof payload.email === "string" ? payload.email : null, aal: typeof payload.aal === "string" ? payload.aal : null } };
  } catch (e) {
    const code = (e as { code?: string }).code ?? "";
    if (code === "ERR_JWT_EXPIRED") return { ok: false, reason: "expired" };
    if (code === "ERR_JWT_CLAIM_VALIDATION_FAILED") return { ok: false, reason: "wrong_audience_or_issuer" };
    return { ok: false, reason: "invalid_token" };
  }
}
