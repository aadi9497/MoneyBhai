/**
 * Server-only (never imported by browser code): the approved-synthetic-fixture boundary for
 * `identify_statement_schema`.
 *
 * The server holds the canonical content of each approved synthetic fixture. For a request it
 *  1. finds the fixture by the fingerprint the browser computed from the actual upload;
 *  2. REBUILDS the complete model input itself from that canonical content and the account's
 *     kind and currency (the only fields a browser may choose — both strictly enumerated);
 *  3. accepts the request only if the browser's input is identical in EVERY field (rows,
 *     headers, preamble, sample selection, row count, width and the local-analysis hints);
 *  4. returns the canonical input, from which the model request is built.
 * A forged fingerprint, an altered or injected row, an extra field or a client-written hint
 * cannot reach the model. A profile's name or a claim that data is synthetic is never enough.
 */
import { isDeepStrictEqual } from "node:util";
import { buildStatementContext } from "@/lib/finance/schema-proposal";
import type { PolicyDecision } from "../privacy";
import { APPROVED_FIXTURE_CONTENT } from "./approved-fixture-content.generated";
import { verifyClassificationInput } from "./classification-verifier";

type Submitted = { account?: { kind?: string; currency?: string }; [k: string]: unknown };

/** The first difference between two values, as a path (for a precise, data-free denial reason). */
function firstDifference(a: unknown, b: unknown, path = "input"): string | null {
  if (isDeepStrictEqual(a, b)) return null;
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    for (const k of keys) {
      const d = firstDifference((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], Array.isArray(a) ? `${path}[${k}]` : `${path}.${k}`);
      if (d) return d;
    }
  }
  return path;
}

export function verifyFixtureInput(sha256: string, operation: string, input: unknown): PolicyDecision {
  const deny = (reason: string): PolicyDecision => ({ allowed: false, reason: `${reason} In this phase only MoneyBhai's approved synthetic test statements may be analysed by AI; other files stay on the device.` });
  if (operation === "classify_transactions") return verifyClassificationInput(sha256, input);
  if (operation !== "identify_statement_schema") return deny("This operation does not accept fixture uploads.");
  const fixture = APPROVED_FIXTURE_CONTENT[sha256];
  if (!fixture) return deny("This file is not an approved synthetic fixture.");
  const account = (input as Submitted)?.account;
  if (!account?.kind || !account?.currency) return deny("The account kind and currency are missing.");
  const canonical = buildStatementContext(fixture.rows.map((r) => [...r]), { kind: account.kind, currency: account.currency });
  const diff = firstDifference(canonical, input);
  if (diff) return deny(`The submitted structure differs from the approved fixture “${fixture.id}” at ${diff}.`);
  return { allowed: true, reason: `Approved synthetic fixture “${fixture.id}” (every model-bound field verified).`, canonicalInput: canonical };
}
