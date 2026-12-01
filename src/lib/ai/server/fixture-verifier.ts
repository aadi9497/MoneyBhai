/**
 * Server-only (never imported by browser code): verifies that an
 * `identify_statement_schema` request carries rows of an APPROVED SYNTHETIC
 * FIXTURE — the file's fingerprint must be on the allowlist AND every row sent
 * must hash to a row of that file at the same position. A profile's name, a
 * file name or a claim that data is synthetic is never enough. Anything else
 * (real or unapproved uploads) is refused before any model call.
 */
import { createHash } from "node:crypto";
import { APPROVED_FIXTURES } from "../approved-fixtures.generated";
import type { PolicyDecision } from "../privacy";

const rowHash = (index: number, cells: readonly string[]) => createHash("sha256").update(JSON.stringify([index, cells])).digest("hex");

export function verifyFixtureInput(sha256: string, operation: string, input: unknown): PolicyDecision {
  const deny = (reason: string): PolicyDecision => ({ allowed: false, reason: `${reason} In this phase only MoneyBhai's approved synthetic test statements may be analysed by AI; other files stay on the device.` });
  if (operation !== "identify_statement_schema") return deny("This operation does not accept fixture uploads.");
  const fixture = APPROVED_FIXTURES.find((f) => f.sha256 === sha256);
  if (!fixture) return deny("This file is not an approved synthetic fixture.");
  const i = input as { totalRows?: number; rows?: { index: number; cells: string[] }[] };
  if (i.totalRows !== fixture.rowCount) return deny("The row count does not match the approved fixture.");
  const rows = i.rows ?? [];
  const foreign = rows.filter((r) => fixture.rowHashes[r.index] !== rowHash(r.index, r.cells));
  if (!rows.length || foreign.length) return deny(`${foreign.length || "No"} row(s) do not belong to the approved fixture.`);
  return { allowed: true, reason: `Approved synthetic fixture “${fixture.id}” (content verified row by row).` };
}
