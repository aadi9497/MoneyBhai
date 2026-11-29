/**
 * Regression tests for the AI workflow gates and the financial grounding of AI insights.
 * Synthetic demo data and scripted model doubles only — nothing here is live Gemini.
 */
import { describe, expect, it } from "vitest";
import {
  APPROVED_DATASET_IDS,
  AiRuntime,
  RemoteAiRunner,
  aiAvailability,
  aiClassifyMonth,
  aiConfigFromEnv,
  aiInsights,
  aiQuestions,
  applyAiClassification,
  describeAiResult,
  runDemoOperation,
  workflowState,
  type LlmProvider,
  type LlmRequest,
  type LlmResult,
} from "@/lib/ai";
import { buildDemoInsightsContext, rebuildApprovedDemo, type DemoInsightsContext } from "@/lib/app/demo-ledger";
import { checkInsightClaims, insightsContext, renderInsightText } from "@/lib/app/insights-context";
import { overviewModel } from "@/lib/app/overview";
import { buildTxnViews } from "@/lib/finance/reconcile";
import { fmt } from "@/lib/format";
import { applyDecisions, approveMonthFromPreview, buildPreview, decisionInput, recordPreview, reopenMonthWithReason, type Workspace } from "@/lib/reconciliation";
import { browserDemo, D, NOW, USER_CHOICES } from "./helpers-demo-browser";

class ScriptedGemini implements LlmProvider {
  readonly name = "gemini";
  readonly model = "gemini-3.5-flash-lite";
  readonly live = true;
  readonly requests: LlmRequest[] = [];
  constructor(private readonly reply: (req: LlmRequest) => unknown) {}
  async generateJson(req: LlmRequest): Promise<LlmResult> {
    this.requests.push(req);
    return { ok: true, json: this.reply(req), model: this.model, usage: { inputTokens: null, outputTokens: null } };
  }
}
const serverRuntime = (m: LlmProvider) => new AiRuntime({ config: aiConfigFromEnv({ MONEYBHAI_AI_PROVIDER: "gemini" }), provider: m, approvedDatasets: APPROVED_DATASET_IDS, now: () => NOW.getTime() });
const ORIGIN = { kind: "approved_synthetic" as const, datasetId: D.id };

/** The browser's runner, talking to a server runtime through a JSON round trip; records every request body. */
function browserRunner(rt: AiRuntime, bodies: string[] = []) {
  return new RemoteAiRunner({
    fetch: async (_url, init) => {
      bodies.push(init.body);
      const b = JSON.parse(init.body) as { operation: "insights"; datasetId: string; demoContext?: unknown };
      return { status: 200, json: async () => JSON.parse(JSON.stringify(await runDemoOperation(rt, b.datasetId, b.operation, b.demoContext))) };
    },
  });
}

const goodReply = () => ({
  insights: [
    { title: "Where the money went", kind: "observation", text: "Hobbies took the largest share: {{category:hobbies}}, out of {{expenditure}}.", metricsUsed: ["category:hobbies", "expenditure"] },
    { title: "Savings", kind: "observation", text: "You kept {{netSavings}}, a {{savingsRate}}.", metricsUsed: ["netSavings", "savingsRate"] },
  ],
});

async function approvedInsights(ws: Workspace, filter = { period: "lifetime" as const }, model = new ScriptedGemini(goodReply), bodies: string[] = []) {
  const req = buildDemoInsightsContext(ws, D, filter);
  if (!req.ok) throw new Error(req.reason);
  const rt = serverRuntime(model);
  const out = await aiInsights(browserRunner(rt, bodies), ws, ORIGIN, filter, req.context);
  return { req, out, model, rt };
}

// ---------------------------------------------------------------------------
// Issue 1: AI classification and questions at the right workflow step
// ---------------------------------------------------------------------------

describe("1–2. AI classification works at the right step; the mandatory gates stay enforced", () => {
  it("is offered once sources are confirmed (questions open), and the server's suggestions apply to the browser's transactions", async () => {
    const ws = await browserDemo(USER_CHOICES, { approve: false, answer: false });
    expect(workflowState(ws, D.month).step).toBe("clarification");
    expect(aiAvailability(ws, D.month, "classify")).toMatchObject({ allowed: true });
    expect(aiAvailability(ws, D.month, "questions")).toMatchObject({ allowed: true });
    const pending = buildTxnViews(ws.engine).filter((v) => v.effectiveType === "pending");
    const model = new ScriptedGemini((req) => {
      const ids = [...req.user.matchAll(/"txnId":"([^"]+)"/g)].map((m) => m[1]);
      return { suggestions: ids.map((txnId) => ({ txnId, type: "personal_expense", categoryId: "miscellaneous", incomeSourceId: null, confidence: "low", reason: "Scripted." })), questions: [] };
    });
    const out = await aiClassifyMonth(browserRunner(serverRuntime(model)), ws, D.month, ORIGIN);
    const r = describeAiResult(out);
    expect(r).toMatchObject({ kind: "live", usable: true });
    const after = applyAiClassification(ws, out, NOW);
    expect(Object.keys(after.engine.suggestions ?? {}).length).toBeGreaterThanOrEqual(1);
    expect(pending.length).toBeGreaterThan(0);
  });

  it("before sources are confirmed it is refused with the specific missing prerequisite, and no model is called", async () => {
    const ws = await browserDemo(USER_CHOICES, { confirmSources: false });
    const a = aiAvailability(ws, D.month, "classify");
    expect(a).toMatchObject({ allowed: false, step: "source_collection" });
    expect(a.reason).toMatch(/available once your sources are confirmed\. Finish the Sources step first/);
    const model = new ScriptedGemini(() => ({ suggestions: [] }));
    const out = await aiClassifyMonth(browserRunner(serverRuntime(model)), ws, D.month, ORIGIN);
    expect(out.error?.code).toBe("workflow_gate");
    expect(describeAiResult(out).label).toMatch(/^AI unavailable — AI classification is available once your sources are confirmed/);
    expect(model.requests).toHaveLength(0);
  });

  it("for an approved month it is refused and the user is told to start a revision; during a revision it is offered again", async () => {
    const approved = await browserDemo();
    expect(workflowState(approved, D.month).step).toBe("approved");
    expect(aiAvailability(approved, D.month, "classify").reason).toMatch(/not offered for an approved month.*start a revision/);
    const revising = reopenMonthWithReason(approved, D.month, "Recheck a category", "Please reopen July 2026 for revision.", NOW);
    // The preview shown for the earlier approval no longer counts: the revision is a new draft.
    expect(workflowState(revising, D.month).step).toBe("preview");
    expect(aiAvailability(revising, D.month, "classify").allowed).toBe(true);
  });

  it("AI questions are refused once every question is answered, with the reason; approval is never an AI operation", async () => {
    const ws = await browserDemo(USER_CHOICES, { approve: false });
    expect(workflowState(ws, D.month).step).toBe("preview");
    const q = aiAvailability(ws, D.month, "questions");
    expect(q.allowed).toBe(false);
    expect(q.reason).toMatch(/every question for this month is answered/);
    const out = await aiQuestions(browserRunner(serverRuntime(new ScriptedGemini(() => ({ questions: [] })))), ws, D.month, ORIGIN);
    expect(out.error?.code).toBe("workflow_gate");
    // A preview recorded and unchanged puts the month at approval, where no AI is offered.
    const shown = recordPreview(ws, buildPreview(ws, D.month, NOW));
    expect(workflowState(shown, D.month).step).toBe("approval");
    expect(aiAvailability(shown, D.month, "classify").allowed).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Issue 2: insights grounded in the approved ledger
// ---------------------------------------------------------------------------

describe("3. AI insights agree with the approved dashboard", () => {
  it("the model is given exactly the Overview's approved metrics, and rendered values equal the dashboard's", async () => {
    const ws = await browserDemo();
    const { req, out, model } = await approvedInsights(ws);
    const dashboard = overviewModel(ws, { period: "lifetime" });
    const r = describeAiResult(out);
    expect(r).toMatchObject({ kind: "live", usable: true });
    expect(r.data!.contextHash).toBe(req.local.hash);
    // What the model saw: the approved totals, as the Overview computes them.
    const sent = model.requests[0].user;
    expect(sent).toContain(`{{income}} — total income = ${(dashboard.totals.incomeMinor / 100).toFixed(2)} AUD`);
    expect(sent).toContain(`{{expenditure}} — total personal expenditure = ${(dashboard.totals.expensesMinor / 100).toFixed(2)} AUD`);
    const hobbies = dashboard.categories.find((c) => c.id === "hobbies")!;
    expect(sent).toContain(`{{category:hobbies}} — Hobbies expenditure = ${(hobbies.totalMinor / 100).toFixed(2)} AUD`);
    // What the user sees: every value is inserted by MoneyBhai, with its meaning.
    const text = renderInsightText(r.data!.insights[0].text, req.local.metrics, "AUD");
    expect(text).toBe(`Hobbies took the largest share: Hobbies expenditure (${fmt(hobbies.totalMinor, "AUD")}), out of total personal expenditure (${fmt(dashboard.totals.expensesMinor, "AUD")}).`);
    expect(renderInsightText(r.data!.insights[1].text, req.local.metrics, "AUD")).toContain(`savings rate (${dashboard.totals.savingsRatePercent!.toFixed(2)}%)`);
  });
});

describe("4. Draft figures can never appear as approved insights", () => {
  it("an unapproved demo month offers no AI insights, and a request without the approved context never reaches the model", async () => {
    const draft = await browserDemo(USER_CHOICES, { approve: false });
    expect(buildDemoInsightsContext(draft, D, { period: "lifetime" })).toMatchObject({ ok: false, reason: expect.stringMatching(/Approve the demo month first/) });
    const model = new ScriptedGemini(goodReply);
    const out = await runDemoOperation(serverRuntime(model), D.id, "insights");
    expect(out).toMatchObject({ liveAi: false, data: null, error: { code: "context_unsupported" } });
    expect(model.requests).toHaveLength(0);
  });
});

describe("5. Modified demo transactions cannot produce misleading insights", () => {
  it("a different classification than the one the hash claims is refused by the server before any model call", async () => {
    const ws = await browserDemo();
    const req = buildDemoInsightsContext(ws, D, { period: "lifetime" });
    if (!req.ok) throw new Error(req.reason);
    const tampered: DemoInsightsContext = { ...req.context, entries: req.context.entries.map((e) => (e.categoryId === "shopping" ? { ...e, categoryId: "hobbies" } : e)) };
    const model = new ScriptedGemini(goodReply);
    const out = await runDemoOperation(serverRuntime(model), D.id, "insights", tampered);
    expect(out).toMatchObject({ data: null, error: { code: "context_mismatch" } });
    expect(model.requests).toHaveLength(0);
  });

  it("transactions that are not the dataset's, manual entries and personal amounts are not reproducible: no AI insights", async () => {
    const ws = await browserDemo();
    const req = buildDemoInsightsContext(ws, D, { period: "lifetime" });
    if (!req.ok) throw new Error(req.reason);
    const extra: DemoInsightsContext = { ...req.context, entries: [...req.context.entries, { txnId: "txn_invented_0001", type: "personal_expense", categoryId: "food" }] };
    expect(() => rebuildApprovedDemo(D, extra)).toThrow(/differ from the synthetic dataset/);
    const model = new ScriptedGemini(goodReply);
    expect(await runDemoOperation(serverRuntime(model), D.id, "insights", extra)).toMatchObject({ error: { code: "context_unsupported" } });
    expect(model.requests).toHaveLength(0);

    // A personal amount on a demo transaction (approved in the browser) is outside what the replay supports.
    let shared = await browserDemo(USER_CHOICES, { approve: false });
    const noodle = buildTxnViews(shared.engine).find((v) => v.txn.description.includes("NOODLE"))!;
    shared = applyDecisions(shared, [decisionInput.parse({ kind: "personal_share", txnId: noodle.txn.id, personalShare: "10.00", userStatement: "My share was 10.00." })], NOW).ws;
    const p = buildPreview(shared, D.month, NOW);
    shared = approveMonthFromPreview(recordPreview(shared, p), D.month, { previewHash: p.hash, userStatement: "Yes, I explicitly approve the complete July 2026 preview as final.", now: NOW });
    expect(buildDemoInsightsContext(shared, D, { period: "lifetime" })).toMatchObject({ ok: false, reason: expect.stringMatching(/personal amounts/) });
  });
});

describe("6. Filters and ledger revisions invalidate incompatible insights", () => {
  it("a category filter is a different context (new hash, new cache entry), and is reproduced by the server", async () => {
    const ws = await browserDemo();
    const model = new ScriptedGemini(goodReply);
    const rt = serverRuntime(model);
    const all = buildDemoInsightsContext(ws, D, { period: "lifetime" });
    const hobbies = buildDemoInsightsContext(ws, D, { period: "lifetime", categoryId: "hobbies" });
    if (!all.ok || !hobbies.ok) throw new Error("context");
    expect(hobbies.local.hash).not.toBe(all.local.hash);
    expect(hobbies.local.key).not.toBe(all.local.key);
    const a = await aiInsights(browserRunner(rt), ws, ORIGIN, { period: "lifetime" }, all.context);
    const again = await aiInsights(browserRunner(rt), ws, ORIGIN, { period: "lifetime" }, all.context);
    const h = await aiInsights(browserRunner(rt), ws, ORIGIN, { period: "lifetime", categoryId: "hobbies" }, hobbies.context);
    expect([a.status, again.status, h.status]).toEqual(["live", "cached", "live"]);
    expect(model.requests).toHaveLength(2);
    expect(h.data!.contextHash).toBe(hobbies.local.hash);
  });

  it("a re-approved revision changes the context key, so insights shown for version 1 are hidden", async () => {
    const v1 = await browserDemo();
    const before = insightsContext(v1, { period: "lifetime" });
    let v2 = reopenMonthWithReason(v1, D.month, "Yarn is a hobby", "Please reopen July 2026 for revision.", NOW);
    const yarn = buildTxnViews(v2.engine).find((v) => v.txn.description.includes("Yarn"))!;
    v2 = applyDecisions(v2, [decisionInput.parse({ kind: "classify", txnId: yarn.txn.id, classification: { type: "personal_expense", categoryId: "hobbies", incomeSourceId: null }, scope: "this", confirmPermanent: false, note: null, userStatement: "Yarn is a hobby." })], NOW).ws;
    // While the revision is a draft, the approved version 1 stays official: same context.
    expect(insightsContext(v2, { period: "lifetime" }).key).toBe(before.key);
    const p = buildPreview(v2, D.month, NOW);
    v2 = approveMonthFromPreview(recordPreview(v2, p), D.month, { previewHash: p.hash, userStatement: "Yes, I explicitly approve the complete July 2026 preview as final.", now: NOW });
    const after = insightsContext(v2, { period: "lifetime" });
    expect(after.key).not.toBe(before.key);
    expect(after.hash).not.toBe(before.hash);
  });

  it("a reply made for another context is never used, even if the server sends one", async () => {
    const ws = await browserDemo();
    const req = buildDemoInsightsContext(ws, D, { period: "lifetime" });
    if (!req.ok) throw new Error(req.reason);
    const wrongServer = new RemoteAiRunner({ fetch: async () => ({ status: 200, json: async () => ({ operation: "insights", status: "live", liveAi: true, provider: "gemini", model: "gemini-3.5-flash-lite", data: { insights: goodReply().insights, contextHash: "0123456789abcdef" }, fallback: null, error: null, provisional: true, notes: [] }) }) });
    const out = await aiInsights(wrongServer, ws, ORIGIN, { period: "lifetime" }, req.context);
    expect(out).toMatchObject({ data: null, error: { code: "context_mismatch" } });
    expect(describeAiResult(out).usable).toBe(false);
  });
});

describe("7. Fresh and cached grounded insights are usable and labelled correctly", () => {
  it("live, then cached for the identical approved context", async () => {
    const ws = await browserDemo();
    const { req, rt } = await approvedInsights(ws);
    const second = await aiInsights(browserRunner(rt), ws, ORIGIN, { period: "lifetime" }, req.context);
    expect(describeAiResult(second)).toMatchObject({ kind: "cached", usable: true, label: "Cached AI suggestion — Gemini; no new API call" });
    expect(second.data!.contextHash).toBe(req.local.hash);
  });
});

describe("8. Invalid numerical claims are rejected", () => {
  const metrics = [
    { key: "income", family: "income" as const },
    { key: "expenditure", family: "expenditure" as const },
    { key: "netSavings", family: "netSavings" as const },
    { key: "category:food", family: "category" as const },
  ];
  const check = (text: string, metricsUsed: string[], title = "Insight") => checkInsightClaims({ title, text, metricsUsed }, metrics);
  it("rejects free numbers, wrong meanings, unknown or unlisted references and numeric titles", () => {
    expect(check("You spent 338.60 this month.", [])).toMatchObject({ ok: false, problem: expect.stringMatching(/states a number/) });
    expect(check("Your total spending was {{category:food}}.", ["category:food"])).toMatchObject({ ok: false, problem: expect.stringMatching(/different meaning/) });
    expect(check("Your income was {{expenditure}}.", ["expenditure"])).toMatchObject({ ok: false, problem: expect.stringMatching(/different meaning/) });
    expect(check("You saved {{income}}.", ["income"])).toMatchObject({ ok: false });
    expect(check("Rent was {{category:rent}}.", ["category:rent"])).toMatchObject({ ok: false, problem: expect.stringMatching(/unknown figures/) });
    expect(check("Food was {{category:food}}.", [])).toMatchObject({ ok: false, problem: expect.stringMatching(/metricsUsed/) });
    expect(check("Food cost {{category:food}}.", ["category:food"], "Top 3 tips")).toMatchObject({ ok: false, problem: expect.stringMatching(/title/) });
    expect(check("Food came to {{category:food}}, and in total you spent {{expenditure}}.", ["category:food", "expenditure"])).toMatchObject({ ok: true });
    expect(check("Out of your total spending, food took {{category:food}}.", ["category:food"])).toMatchObject({ ok: true });
  });

  it("the server drops invalid insights and keeps valid ones, and hypothetical ideas are labelled as such", async () => {
    const ws = await browserDemo();
    const reply = {
      insights: [
        { title: "Wrong total", kind: "observation", text: "Your total spending was {{category:hobbies}}.", metricsUsed: ["category:hobbies"] },
        { title: "Invented", kind: "observation", text: "You spent 500.00 on hobbies.", metricsUsed: [] },
        { title: "Idea", kind: "hypothetical", text: "If you set a budget for hobbies, {{category:hobbies}} would be the place to start.", metricsUsed: ["category:hobbies"] },
      ],
    };
    const { out } = await approvedInsights(ws, { period: "lifetime" }, new ScriptedGemini(() => reply));
    expect(out.data!.insights.map((x) => [x.title, x.kind])).toEqual([["Idea", "hypothetical"]]);
    expect(out.notes.join(" ")).toMatch(/Dropped insight “Wrong total”.*Dropped insight “Invented”/);
  });
});

describe("9. Private financial data stays out of external AI processing", () => {
  it("the browser sends only dataset references for demo insights — no amounts, descriptions or file content", async () => {
    const ws = await browserDemo();
    const bodies: string[] = [];
    await approvedInsights(ws, { period: "lifetime" }, new ScriptedGemini(goodReply), bodies);
    expect(bodies).toHaveLength(1);
    const body = JSON.parse(bodies[0]) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["datasetId", "demoContext", "operation"]);
    expect(Object.keys(body.demoContext as object).sort()).toEqual(["documents", "entries", "expectedHash", "filter"]);
    expect(bodies[0]).not.toMatch(/\d+\.\d{2}|GLAZEWORKS|NOODLE|Yarn|kestrel-everyday-2026-07\.csv|Demo maker/);
  });

  it("a personal profile's data is refused in the default (demo) configuration", async () => {
    const rt = serverRuntime(new ScriptedGemini(goodReply));
    const out = await rt.run({ operation: "insights", profileId: "someone", origin: { kind: "user", consent: true }, input: { currency: "USD", period: "All", metrics: [] } });
    expect(out.error?.code).toBe("policy_denied");
  });
});

describe("10. Reconciliation accuracy is unchanged", () => {
  it("the server's rebuild of an approved demo equals the browser's approved ledger, figure for figure", async () => {
    const ws = await browserDemo();
    const req = buildDemoInsightsContext(ws, D, { period: "lifetime" });
    if (!req.ok) throw new Error(req.reason);
    const server = overviewModel(rebuildApprovedDemo(D, req.context), { period: "lifetime" });
    const browser = overviewModel(ws, { period: "lifetime" });
    expect(server.totals).toEqual(browser.totals);
    expect(server.categories).toEqual(browser.categories);
  });
});
