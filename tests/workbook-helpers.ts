import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HISTORY_FILE } from "../scripts/generate-history-workbook";
import { readWorkbook } from "@/lib/files/xlsx";
import { approveMonth, confirmHistoricalMonths, importHistoricalWorkbook } from "@/lib/finance/actions";
import { demoProfileState } from "@/lib/finance/state";
import type { ProfileState } from "@/lib/finance/types";
import { applyHistoricalMapping, looksTabular, sheetRows, suggestHistoricalMapping, suggestLabelMaps } from "@/lib/finance/workbook";
import { TYPE_LABELS } from "@/lib/format";
import { FIXED_NOW, FIXTURES } from "./helpers";

/** Import the synthetic historical workbook exactly as the Import screen does. */
export const bytes = (file: string) => new Uint8Array(readFileSync(join(FIXTURES, "demo", file)));
export async function importDemoHistory(state: ProfileState = demoProfileState()) {
  const grids = await readWorkbook(bytes(HISTORY_FILE));
  const sheets = grids.map(sheetRows).filter((s) => looksTabular(s.rows));
  const mapping = suggestHistoricalMapping(sheets[0].rows);
  const maps = suggestLabelMaps(sheets, mapping, { categories: state.categories, accounts: state.accounts, typeLabels: TYPE_LABELS });
  const result = applyHistoricalMapping(sheets, mapping, maps, { defaultAccountId: "demo-checking", accounts: state.accounts });
  const outcome = importHistoricalWorkbook(state, { fileName: HISTORY_FILE, fileFingerprint: "fp-history", rows: result.rows, now: FIXED_NOW });
  return { grids, sheets, mapping, maps, result, outcome };
}

export async function approvedDemoHistory() {
  const { outcome } = await importDemoHistory();
  let state = confirmHistoricalMonths(outcome.state, outcome.months, FIXED_NOW);
  for (const m of outcome.months) state = approveMonth(state, m, null, FIXED_NOW);
  return state;
}

