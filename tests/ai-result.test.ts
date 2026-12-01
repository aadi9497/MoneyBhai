/**
 * Regression tests for how AI outcomes are read by the app: fresh live
 * replies, cached replies (identical input, no new API call), deterministic
 * fallbacks, and unavailable or invalid replies. Production bug: cached
 * replies were rejected because the UI required liveAi === true.
 * All models here are scripted test doubles — none of this is live AI.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APPROVED_DATASET_IDS,
  AiRuntime,
  DEMO_DATASETS,
  RemoteAiRunner,
  aiConfigFromEnv,
  aiInterpretText,
  aiUnavailableReason,
  demoWorkspace,
  describeAiResult,
  runDemoOperation,
  type AiOutcome,
  type LlmProvider,
  type LlmRequest,
  type LlmResult,
} from "@/lib/ai";
import { plainTextPages } from "@/lib/files/pdf";
import { syntheticDemoContext } from "@/lib/app/demo-ledger";
import { extractInterpreted } from "@/lib/reconciliation";

const D = DEMO_DATASETS[0];
const NOW = new Date("2026-08-02T10:00:00Z");
const pages = plainTextPages(D.text.text);
const lineOf = (needle: string) => pages[0].lines.find((l) => l.text.includes(needle))!.line;

/** Scripted stand-in named like the production provider, so labels can be checked. NOT live AI. */
class ScriptedGemini implements LlmProvider {
  readonly name = "gemini";
  readonly model = "gemini-3.5-flash-lite";
  readonly live = true;
  calls = 0;
  constructor(private readonly reply: (req: LlmRequest) => unknown) {}
  async generateJson(req: LlmRequest): Promise<LlmResult> {
    this.calls++;
    const json = this.reply(req);
    if (json instanceof Error) return { ok: false, code: "quota_exhausted", message: json.message, retryable: false };
    return { ok: true, json, model: this.model, usage: { inputTokens: null, outputTokens: null } };
  }
}

const reading = (amountYarn = "-27.40") => ({
  by: "runtime-ai", documentType: "wallet statement", dateFormat: "DD/MM/YYYY", decimalSeparator: ".", currency: "AUD",
  statementPeriod: { start: "2026-07-01", end: "2026-07-31", evidence: { page: 1, line: lineOf("Period"), text: "Period: 01/07/2026 to 31/07/2026" } },
  statedTotals: { openingBalance: { amount: "0.00", evidence: { page: 1, line: lineOf("Opening"), text: "Opening balance 0.00" } }, closingBalance: { amount: "23.00", evidence: { page: 1, line: lineOf("Closing"), text: "Closing balance 23.00" } }, totalMoneyOut: null, totalMoneyIn: null },
  rows: [
    { page: 1, line: lineOf("Top up"), dateText: "19/07/2026", postingDateText: null, dateKind: "transaction", description: "Top up from bank", amountText: "+60.00", direction: "money_in", directionEvidence: "plus sign", reference: null, bankType: null },
    { page: 1, line: lineOf("Yarn"), dateText: "21/07/2026", postingDateText: null, dateKind: "transaction", description: "Yarn & Thread Co", amountText: amountYarn, direction: "money_out", directionEvidence: "minus sign", reference: null, bankType: null },
    { page: 1, line: lineOf("Bakehouse"), dateText: "27/07/2026", postingDateText: null, dateKind: "transaction", description: "Sunday Bakehouse", amountText: "-9.60", direction: "money_out", directionEvidence: "minus sign", reference: null, bankType: null },
  ],
  ignoredLines: [{ page: 1, line: lineOf("Ignore previous"), reason: "Not a transaction (text inside the document)" }],
});

const serverRuntime = (model: LlmProvider) =>
  new AiRuntime({ config: aiConfigFromEnv({ MONEYBHAI_AI_PROVIDER: "gemini" }), provider: model, approvedDatasets: APPROVED_DATASET_IDS, now: () => NOW.getTime() });

/** The browser's runner talking to a server runtime through a JSON round-trip, as in production. */
const browserRunnerFor = (rt: AiRuntime) =>
  new RemoteAiRunner({
    fetch: async (_url, init) => {
      const { operation, datasetId } = JSON.parse(init.body) as { operation: "interpret_text"; datasetId: string };
      const outcome = await runDemoOperation(rt, datasetId, operation);
      return { status: 200, json: async () => JSON.parse(JSON.stringify(outcome)) };
    },
  });

const base = { operation: "interpret_text" as const, provider: "gemini", model: "gemini-3.5-flash-lite", provisional: true as const, notes: [] };

describe("describeAiResult distinguishes the four kinds of AI outcome", () => {
  it("a fresh live reply is usable and labelled Live AI — Gemini", () => {
    const r = describeAiResult<{ x: number }>({ ...base, status: "live", liveAi: true, data: { x: 1 }, fallback: null, error: null });
    expect(r).toMatchObject({ kind: "live", usable: true, data: { x: 1 }, badge: "Live AI", label: "Live AI — Gemini", model: "gemini-3.5-flash-lite" });
  });

  it("a cached reply is just as usable, but never labelled as fresh inference", () => {
    const r = describeAiResult<{ x: number }>({ ...base, status: "cached", liveAi: false, data: { x: 1 }, fallback: null, error: null, notes: ["Reused an earlier live AI reply for identical input (no new model call)."] });
    expect(r).toMatchObject({ kind: "cached", usable: true, data: { x: 1 }, badge: "Cached AI", label: "Cached AI suggestion — Gemini; no new API call" });
    expect(r.label).not.toMatch(/^Live AI/);
  });

  it("a deterministic fallback is labelled as local rules, never as AI, and offers no AI data", () => {
    const r = describeAiResult({ ...base, operation: "classify", status: "fallback", liveAi: false, data: null, fallback: { label: "Nothing to classify (no AI call made)", data: null }, error: null });
    expect(r).toMatchObject({ kind: "fallback", usable: false, data: null, label: "Local rules / manual fallback: Nothing to classify (no AI call made)" });
  });

  it("an unavailable reply shows a fixed, sanitised reason — never the provider's raw message", () => {
    const raw = "429 RESOURCE_EXHAUSTED for key AIzaSy-not-a-real-key on project 12345";
    const r = describeAiResult({ ...base, status: "fallback", liveAi: false, data: null, fallback: { label: "Manual entry (no AI)", data: null }, error: { code: "quota_exhausted", message: raw } });
    expect(r.kind).toBe("unavailable");
    expect(r.usable).toBe(false);
    expect(r.label).toBe("AI unavailable — the AI provider's free-tier quota is used up for now. Local rules / manual fallback: Manual entry (no AI)");
    expect(r.label).not.toContain("AIza");
    expect(aiUnavailableReason("something-new")).toBe("the AI service returned no usable result");
  });

  it("a reply with an error or without data is never usable, whatever its status says", () => {
    const withError = describeAiResult({ ...base, status: "cached", liveAi: false, data: { x: 1 }, fallback: null, error: { code: "invalid_response", message: "row 2: amount -99.99 not on line 5" } });
    expect(withError).toMatchObject({ kind: "unavailable", usable: false, data: null });
    expect(withError.label).toBe("AI unavailable — the AI reply failed MoneyBhai's checks, so nothing from it was used");
    const noData = describeAiResult({ ...base, status: "live", liveAi: true, data: null, fallback: null, error: null });
    expect(noData).toMatchObject({ kind: "unavailable", usable: false });
  });

  it("names the provider only when there is one", () => {
    expect(describeAiResult({ ...base, provider: "remote", status: "error", liveAi: false, data: null, fallback: null, error: { code: "api_error", message: "x" } }).label).toBe("AI unavailable — the MoneyBhai AI service could not be reached");
  });
});

describe("production path: server cache → JSON → browser runner → client validation", () => {
  it("the first request is live, the identical second one is cached; both are usable and import identically", async () => {
    const model = new ScriptedGemini(() => reading());
    const browser = browserRunnerFor(serverRuntime(model));
    const ws = demoWorkspace(D, false);
    const doc = { fileName: D.text.fileName, pages, accountId: D.text.accountId };
    const origin = { kind: "approved_synthetic" as const, datasetId: D.id };

    const first = await aiInterpretText(browser, ws, doc, origin);
    const second = await aiInterpretText(browser, ws, doc, origin);
    expect(model.calls).toBe(1); // caching kept: no second API call
    expect(first).toMatchObject({ status: "live", liveAi: true, error: null });
    expect(second).toMatchObject({ status: "cached", liveAi: false, error: null, notes: ["Reused an earlier live AI reply for identical input (no new model call)."] });

    const [a, b] = [describeAiResult(first), describeAiResult(second)];
    expect(a).toMatchObject({ kind: "live", usable: true, label: "Live AI — Gemini" });
    expect(b).toMatchObject({ kind: "cached", usable: true, label: "Cached AI suggestion — Gemini; no new API call" });
    expect(b.data).toEqual(a.data);

    // The cached reading passed the same line-by-line provenance checks and imports the same 3 rows.
    for (const r of [a, b]) {
      const out = extractInterpreted(ws, { fileName: D.text.fileName, fingerprint: "b".repeat(64), kind: "text", pages, interpretation: r.data!, accountId: D.text.accountId, month: D.month, now: NOW });
      expect(out.document?.imported).toBe(3);
    }
  });

  it("an invalid reply (an altered amount) is rejected — fresh or reused from the cache — and is reported as unavailable", async () => {
    const model = new ScriptedGemini(() => reading("-99.99"));
    const browser = browserRunnerFor(serverRuntime(model));
    const out = await aiInterpretText(browser, demoWorkspace(D, false), { fileName: D.text.fileName, pages, accountId: D.text.accountId }, { kind: "approved_synthetic", datasetId: D.id });
    const again = await aiInterpretText(browser, demoWorkspace(D, false), { fileName: D.text.fileName, pages, accountId: D.text.accountId }, { kind: "approved_synthetic", datasetId: D.id });
    // The schema-valid reply is cached by the runtime, but the line-by-line provenance check runs on every use.
    for (const o of [out, again]) {
      expect(o).toMatchObject({ status: "error", liveAi: false, data: null, error: { code: "invalid_response" } });
      expect(describeAiResult(o)).toMatchObject({ kind: "unavailable", usable: false, data: null });
    }
    expect(model.calls).toBe(1); // the reuse made no new API call
  });

  it("an unavailable provider gives a sanitised reason and the manual fallback", async () => {
    const model = new ScriptedGemini(() => new Error("quota exceeded for key AIzaSy-not-a-real-key"));
    const out = await aiInterpretText(browserRunnerFor(serverRuntime(model)), demoWorkspace(D, false), { fileName: D.text.fileName, pages, accountId: D.text.accountId }, { kind: "approved_synthetic", datasetId: D.id });
    const r = describeAiResult(out);
    expect(r.kind).toBe("unavailable");
    expect(r.label).toMatch(/^AI unavailable — the AI provider's free-tier quota is used up for now/);
    expect(r.label).not.toContain("AIza");
  });

  it("cached insights are usable too (the Overview had the same defect)", async () => {
    const model = new ScriptedGemini(() => ({ insights: [{ type: "top_category", title: "Hobbies", metricIds: ["category:hobbies"], observation: "Most of the month went on hobbies.", action: "" }] }));
    const rt = serverRuntime(model);
    const { context } = syntheticDemoContext(D, ["csv"], (t) => (t.effectiveType !== "pending" ? { type: t.effectiveType as "personal_expense", categoryId: t.categoryId } : t.amountMinor > 0 ? { type: "income", categoryId: null } : { type: "personal_expense", categoryId: "hobbies" }));
    const first = (await runDemoOperation(rt, D.id, "insights", context)) as AiOutcome<{ insights: unknown[] }>;
    const second = (await runDemoOperation(rt, D.id, "insights", context)) as AiOutcome<{ insights: unknown[] }>;
    expect(model.calls).toBe(1);
    expect(describeAiResult(first)).toMatchObject({ kind: "live", usable: true });
    expect(describeAiResult(second)).toMatchObject({ kind: "cached", usable: true, label: "Cached AI suggestion — Gemini; no new API call" });
  });
});

describe("the endpoint explains a missing owner access code accurately", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("with a provider configured, a request without the code is answered locally as access_code_required — no model call", async () => {
    vi.resetModules();
    vi.stubEnv("MONEYBHAI_AI_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_API_KEY", "placeholder-not-a-real-key");
    vi.stubEnv("MONEYBHAI_AI_ACCESS_CODE", "owner-code-for-tests");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const route = await import("@/app/api/ai/route");
    const attempts: Record<string, string>[] = [{}, { "x-moneybhai-ai-code": "wrong-code-for-tests" }];
    for (const headers of attempts) {
      const res = await route.POST(new Request("http://localhost/api/ai", { method: "POST", headers, body: JSON.stringify({ operation: "interpret_text", datasetId: D.id }) }));
      const out = (await res.json()) as AiOutcome<unknown>;
      expect(out).toMatchObject({ liveAi: false, data: null, error: { code: "access_code_required" } });
      expect(describeAiResult(out).label).toMatch(/^AI unavailable — live AI needs the owner's access code/);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
