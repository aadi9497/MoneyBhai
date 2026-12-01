/**
 * Restricted live demonstration: runs an AI operation on a server-held,
 * approved synthetic dataset through the same deterministic pipeline the
 * skill uses. The caller can only choose the dataset and the operation.
 */
import { parseCsvText } from "@/lib/finance/csv";
import { plainTextPages } from "@/lib/files/pdf";
import { confirmSourceGate, createWorkspace, extractTabular, onboardingInput, updateInventory, type Workspace } from "@/lib/reconciliation";
import { insightsContext } from "@/lib/app/insights-context";
import { aiClassifyMonth, aiIdentifyAccount, aiInsights, aiInterpretText, aiMapTabular, aiProposeRule, aiQuestions } from "./assist";
import { DemoContextError, demoInsightsContext, rebuildApprovedDemo } from "@/lib/app/demo-ledger";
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

export async function runDemoOperation(rt: AiRuntime, datasetId: string, operation: AiOperation, demoContext?: unknown) {
  const d = demoDataset(datasetId);
  if (!d) return { error: `Unknown dataset “${datasetId}”.` };
  const origin = { kind: "approved_synthetic" as const, datasetId };
  switch (operation) {
    case "classify_transactions":
      return { error: "Transaction classification needs the user's own approved synthetic transactions and profile context; it is not available for server-held demo datasets." };
    case "identify_statement_schema":
      // Never answered from a server-held dataset: it must analyse the uploaded file itself (approved-fixture path).
      return { error: "Statement structure analysis needs the uploaded file's own structure; it is not available for server-held demo datasets." };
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
      // Grounded in the user's APPROVED demo ledger, rebuilt here from the synthetic data (never an unreconciled draft).
      const local = (code: "context_unsupported" | "context_mismatch", message: string) => ({ operation: "insights" as const, status: "fallback" as const, liveAi: false, provider: rt.provider.name, model: rt.provider.model, data: null, fallback: { label: "Calculated insights from your approved figures (no AI)", data: null }, error: { code, message }, provisional: true as const, notes: [] as string[] });
      const parsed = demoInsightsContext.safeParse(demoContext);
      if (!parsed.success) return local("context_unsupported", "AI insights need the approved demo figures for this view; none were provided. No model was called.");
      let ws: Workspace;
      try {
        ws = rebuildApprovedDemo(d, parsed.data);
      } catch (e) {
        return local("context_unsupported", `${e instanceof DemoContextError ? e.message : "This view cannot be reproduced from the synthetic demo."} No model was called.`);
      }
      if (insightsContext(ws, parsed.data.filter).hash !== parsed.data.expectedHash) return local("context_mismatch", "The server's rebuild of the approved demo figures does not match this view. No model was called.");
      return aiInsights(rt, ws, origin, parsed.data.filter);
    }
  }
}
