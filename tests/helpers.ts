import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyMapping, parseCsvText } from "@/lib/finance/csv";
import { importStatement } from "@/lib/finance/actions";
import { sha256Hex } from "@/lib/finance/ids";
import type { ColumnMapping, ProfileState } from "@/lib/finance/types";

export const FIXTURES = join(process.cwd(), "fixtures", "synthetic");
export const FIXED_NOW = new Date("2026-11-28T12:00:00Z");

export const readFixture = (path: string) => readFileSync(join(FIXTURES, path), "utf8");

/** Import a statement exactly as the app does: parse → map → fingerprint → import. */
export async function importText(state: ProfileState, text: string, fileName: string, accountId: string, mapping?: ColumnMapping) {
  const account = state.accounts.find((a) => a.id === accountId)!;
  const useMapping = mapping ?? state.mappings[accountId];
  const parsed = parseCsvText(text);
  const mapped = applyMapping(parsed.rows, useMapping, account.currency);
  if (mapped.errors.length) throw new Error(`Row errors: ${JSON.stringify(mapped.errors)}`);
  return importStatement(state, {
    accountId,
    fileName,
    fileFingerprint: await sha256Hex(text),
    rows: mapped.rows,
    balanceCheck: mapped.balanceCheck,
    mapping: useMapping,
    now: FIXED_NOW,
  });
}

export const importFixture = (state: ProfileState, path: string, accountId: string) =>
  importText(state, readFixture(path), path.split("/").pop()!, accountId);

export const txnBy = (state: ProfileState, description: string) => {
  const found = state.transactions.filter((t) => t.description === description);
  if (found.length !== 1) throw new Error(`Expected exactly one "${description}", found ${found.length}`);
  return found[0];
};
