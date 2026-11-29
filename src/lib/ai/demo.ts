/**
 * Restricted live demonstration: runs an AI operation on a server-held,
 * approved synthetic dataset through the same deterministic pipeline the
 * skill uses. The caller can only choose the dataset and the operation.
 */
import { parseCsvText } from "@/lib/finance/csv";
import { plainTextPages } from "@/lib/files/pdf";
import { buildPreview, confirmSourceGate, createWorkspace, extractTabular, onboardingInput, updateInventory, type Workspace } from "@/lib/reconciliation";
import { money, toDecimalString } from "@/lib/money";
import { aiClassifyMonth, aiIdentifyAccount, aiInterpretText, aiMapTabular, aiProposeRule, aiQuestions } from "./assist";
import { demoDataset, type DemoDataset } from "./demo-datasets";
import type { AiRuntime } from "./runtime";
import type { AiOperation } from "./types";

const DEMO_NOW = new Date("2026-08-02T09:00:00Z");

export function demoWorkspace(d: DemoDataset, withStatement: boolean): Workspace {
  let ws = createWorkspace(onboardingInput.parse(d.onboarding), d.month, DEMO_NOW);
  if (!withStatement) return ws;
  ws = extractTabular(ws, { fileName: d.csv.fileName, fingerprint: d.id.padEnd(64, "0").slice(0, 64), kind: "csv", sheet: null, rows: parseCsvText(d.csv.text).rows, searchableText: d.csv.text, accountId: d.csv.accountId, month: d.month, documentType: "Synthetic bank CSV", dateFormat: { value: d.csv.dateFormat, userStatement: "Synthetic demo dataset: dates are as printed." }, usePostingDates: { value: true, userStatement: "Synthetic demo dataset: posted dates are the transaction dates." }, now: DEMO_NOW }).ws;
  ws = updateInventory(ws, { month: d.month, accountId: d.csv.accountId, action: "confirm_coverage", userStatement: "Synthetic demo dataset covers the month.", now: DEMO_NOW });
  return confirmSourceGate(ws, d.month, "Synthetic demo dataset: these are all the sources.", DEMO_NOW);
}

export async function runDemoOperation(rt: AiRuntime, datasetId: string, operation: AiOperation) {
  const d = demoDataset(datasetId);
  if (!d) return { error: `Unknown dataset “${datasetId}”.` };
  const origin = { kind: "approved_synthetic" as const, datasetId };
  switch (operation) {
    case "interpret_tabular":
      return aiMapTabular(rt, demoWorkspace(d, false), { fileName: d.csv.fileName, rows: parseCsvText(d.csv.text).rows, accountId: d.csv.accountId }, origin);
    case "interpret_text":
      return aiInterpretText(rt, demoWorkspace(d, false), { fileName: d.text.fileName, pages: plainTextPages(d.text.text), accountId: d.text.accountId }, origin);
    case "identify_account":
      return aiIdentifyAccount(rt, demoWorkspace(d, false), { fileName: d.text.fileName, lines: d.text.text.split("\n") }, origin);
    case "interpret_rule":
      return aiProposeRule(rt, demoWorkspace(d, false), d.ruleTexts[0], d.month, origin);
    case "classify":
      return aiClassifyMonth(rt, demoWorkspace(d, true), d.month, origin);
    case "questions":
      return aiQuestions(rt, demoWorkspace(d, true), d.month, origin);
    case "insights": {
      // The demo has no approved ledger: use the synthetic draft preview figures, labelled as such.
      const ws = demoWorkspace(d, true);
      const p = buildPreview(ws, d.month, DEMO_NOW);
      const m = (minor: number) => toDecimalString(money(minor, p.currency));
      const figures: Record<string, string> = { [`${d.month}.income`]: m(p.totals.incomeMinor), [`${d.month}.expenditure`]: m(p.totals.expensesMinor), [`${d.month}.netSavings`]: m(p.totals.netSavingsMinor) };
      for (const c of p.categoryTotals) figures[`${d.month}.category.${c.name}`] = m(c.totalMinor);
      const out = await rt.run({ operation: "insights", profileId: ws.engine.profile.id, origin, input: { currency: p.currency, figures }, fallback: { label: "Deterministic summary (no AI)", data: figures } });
      return { ...out, notes: [...out.notes, "Synthetic demo: figures come from an unapproved synthetic draft, not an approved ledger."] };
    }
  }
}
