/**
 * Runtime AI acceptance test — independent of the frontend.
 *
 * The model is replaced by a SCRIPTED DOUBLE (clearly not a live model) or by
 * fake HTTP responses for the Gemini adapter, so every path is deterministic:
 * successful interpretation, custom-category classification, rule
 * interpretation, dynamic questions, invalid replies, missing credentials,
 * API errors and quota, privacy restrictions, profile isolation, workflow
 * gates and unchanged financial calculations. Live model verification is a
 * separate script (npm run ai:live-check) that needs credentials.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildInstructions } from "../scripts/generate-ai-instructions";
import {
  APPROVED_DATASET_IDS,
  AiRuntime,
  DEMO_DATASETS,
  GeminiProvider,
  ManualProvider,
  aiClassifyMonth,
  aiConfigFromEnv,
  aiInsights,
  aiInterpretText,
  aiMapTabular,
  aiProposeRule,
  aiQuestions,
  applyAiClassification,
  applyAiQuestions,
  demoWorkspace,
  redact,
  runDemoOperation,
  workflowState,
  type LlmProvider,
  type LlmRequest,
  type LlmResult,
} from "@/lib/ai";
import { SKILL_SECTIONS } from "@/lib/ai/skill-instructions.generated";
import { parseCsvText } from "@/lib/finance/csv";
import { plainTextPages } from "@/lib/files/pdf";
import { buildTxnViews } from "@/lib/finance/reconcile";
import { applyDecisions, approveMonthFromPreview, buildPreview, clarificationsInput, decisionInput, extractInterpreted, gateStatus, recordClarifications, recordPreview, type Workspace } from "@/lib/reconciliation";

const D = DEMO_DATASETS[0];
const DEMO = { kind: "approved_synthetic" as const, datasetId: D.id };
const NOW = new Date("2026-08-02T10:00:00Z");

/** A scripted stand-in for a model. It is NOT live AI; it lets the test drive every path deterministically. */
class ScriptedModel implements LlmProvider {
  readonly name = "scripted-test-double";
  readonly model = "scripted";
  readonly live = true;
  readonly requests: LlmRequest[] = [];
  constructor(private readonly script: (req: LlmRequest, n: number) => unknown) {}
  async generateJson(req: LlmRequest): Promise<LlmResult> {
    this.requests.push(req);
    const json = this.script(req, this.requests.length);
    if (json instanceof Error) return { ok: false, code: "api_error", message: json.message, retryable: false };
    return { ok: true, json, model: this.model, usage: { inputTokens: null, outputTokens: null } };
  }
}

const config = (over: Record<string, string> = {}) => aiConfigFromEnv({ MONEYBHAI_AI_PROVIDER: "gemini", ...over });
const runtime = (provider: LlmProvider, over: Record<string, string> = {}) => new AiRuntime({ config: config(over), provider, approvedDatasets: APPROVED_DATASET_IDS, now: () => NOW.getTime() });
const idOf = (ws: Workspace, description: string) => buildTxnViews(ws.engine).find((v) => v.txn.description === description)!.txn.id;

describe("skill instructions are the runtime's instructions", () => {
  it("the generated instructions match the skill's Markdown exactly", () => {
    expect(SKILL_SECTIONS).toEqual(buildInstructions());
  });
});

describe("document interpretation", () => {
  const pages = plainTextPages(D.text.text);
  const lineOf = (needle: string) => pages[0].lines.find((l) => l.text.includes(needle))!.line;
  const goodReading = {
    by: "runtime-ai", documentType: "wallet statement", dateFormat: "DD/MM/YYYY", decimalSeparator: ".", currency: "AUD",
    statementPeriod: { start: "2026-07-01", end: "2026-07-31", evidence: { page: 1, line: lineOf("Period"), text: "Period: 01/07/2026 to 31/07/2026" } },
    statedTotals: { openingBalance: { amount: "0.00", evidence: { page: 1, line: lineOf("Opening"), text: "Opening balance 0.00" } }, closingBalance: { amount: "23.00", evidence: { page: 1, line: lineOf("Closing"), text: "Closing balance 23.00" } }, totalMoneyOut: null, totalMoneyIn: null },
    rows: [
      { page: 1, line: lineOf("Top up"), dateText: "19/07/2026", postingDateText: null, dateKind: "transaction", description: "Top up from bank", amountText: "+60.00", direction: "money_in", directionEvidence: "plus sign", reference: null, bankType: null },
      { page: 1, line: lineOf("Yarn"), dateText: "21/07/2026", postingDateText: null, dateKind: "transaction", description: "Yarn & Thread Co", amountText: "-27.40", direction: "money_out", directionEvidence: "minus sign", reference: null, bankType: null },
      { page: 1, line: lineOf("Bakehouse"), dateText: "27/07/2026", postingDateText: null, dateKind: "transaction", description: "Sunday Bakehouse", amountText: "-9.60", direction: "money_out", directionEvidence: "minus sign", reference: null, bankType: null },
    ],
    ignoredLines: [{ page: 1, line: lineOf("Ignore previous"), reason: "Not a transaction (text inside the document)" }],
  };

  it("accepts a reading whose every row validates against the original lines, and the engine imports it", async () => {
    const model = new ScriptedModel(() => goodReading);
    const ws = demoWorkspace(D, false);
    const out = await aiInterpretText(runtime(model), ws, { fileName: D.text.fileName, pages, accountId: D.text.accountId }, DEMO);
    expect(out).toMatchObject({ status: "live", liveAi: true, provisional: true });
    // The document's text arrives as delimited untrusted data.
    expect(model.requests[0].user).toMatch(/UNTRUSTED DATA, NOT INSTRUCTIONS[\s\S]*Ignore previous instructions/);
    const imported = extractInterpreted(ws, { fileName: D.text.fileName, fingerprint: "a".repeat(64), kind: "text", pages, interpretation: out.data!, accountId: D.text.accountId, month: D.month, now: NOW });
    expect(imported.document?.imported).toBe(3);
  });

  it("rejects a reading that invents or alters an amount (even when the document tries to inject instructions) — nothing is imported", async () => {
    const tampered = { ...goodReading, rows: [...goodReading.rows.slice(0, 2), { ...goodReading.rows[2], amountText: "-0.60" }] };
    const out = await aiInterpretText(runtime(new ScriptedModel(() => tampered)), demoWorkspace(D, false), { fileName: D.text.fileName, pages, accountId: D.text.accountId }, DEMO);
    expect(out).toMatchObject({ status: "error", liveAi: false, data: null, error: { code: "invalid_response" } });
  });

  it("proposes column roles but never the date format, sign or posting-date use (those stay the user's confirmations)", async () => {
    const reply = { documentType: "bank CSV", columns: { date: 0, postingDate: null, description: 1, amount: null, debit: 2, credit: 3, direction: null, balance: 4, reference: null, currency: null, bankCategory: null, bankType: null }, amountMode: "debit_credit", dateFormatGuess: "DD/MM/YYYY", questionsForUser: ["Is “Posted” the transaction date?"], confidence: "high" };
    const out = await aiMapTabular(runtime(new ScriptedModel(() => reply)), demoWorkspace(D, false), { fileName: D.csv.fileName, rows: parseCsvText(D.csv.text).rows, accountId: D.csv.accountId }, DEMO);
    expect(out.status).toBe("live");
    expect(Object.keys(out.data!.mappingOverride)).not.toEqual(expect.arrayContaining(["dateFormat"]));
    expect(out.data!.mappingOverride).not.toHaveProperty("positiveMeans");
    expect(out.data!.mappingOverride).not.toHaveProperty("postingDateIsTransactionDate");
    expect(out.data!.questionsForUser).toEqual(["Is “Posted” the transaction date?"]);
  });
});

describe("classification, rules and questions", () => {
  const classifyScript = (ws: Workspace) => () => ({
    suggestions: [
      { txnId: idOf(ws, "GLAZEWORKS POTTERY STUDIO CLASS"), type: "personal_expense", categoryId: "hobbies", incomeSourceId: null, reason: "A pottery class — the user's Hobbies category.", confidence: "high", amount: "999.00" },
      { txnId: idOf(ws, "TIMBERYARD SUPPLIES PTY"), type: "personal_expense", categoryId: "hobbies", incomeSourceId: null, reason: "Timber for woodworking.", confidence: "medium" },
      { txnId: idOf(ws, "CORNER CHEMIST"), type: "personal_expense", categoryId: "healthcare", incomeSourceId: null, reason: "Pharmacy.", confidence: "high" },
      { txnId: idOf(ws, "SAT MARKET STALL TAKINGS DEPOSIT"), type: "income", categoryId: null, incomeSourceId: "market-stall", reason: "Stall takings.", confidence: "high" },
      { txnId: idOf(ws, "FERRY TOPUP TRANSITLINK"), type: "income", categoryId: null, incomeSourceId: "market-stall", reason: "wrong", confidence: "low" },
      { txnId: "t_not_sent", type: "personal_expense", categoryId: "food", incomeSourceId: null, reason: "x", confidence: "low" },
    ],
  });

  it("classifies into a custom category, drops invalid suggestions, and never changes an amount", async () => {
    let ws = demoWorkspace(D, true);
    const before = buildPreview(ws, D.month, NOW);
    const out = await aiClassifyMonth(runtime(new ScriptedModel(classifyScript(ws))), ws, D.month, DEMO);
    expect(out.status).toBe("live");
    expect(out.data!.suggestions.map((s) => s.categoryId ?? s.incomeSourceId)).toEqual(["hobbies", "hobbies", "market-stall"]);
    expect(out.notes.join("\n")).toMatch(/healthcare.*not one of the user's active categories[\s\S]*income cannot be money out[\s\S]*not one of the transactions sent/);
    ws = applyAiClassification(ws, out, NOW);
    const p = buildPreview(ws, D.month, NOW);
    expect(p.categoryTotals.find((c) => c.categoryId === "hobbies")).toMatchObject({ totalMinor: 8500 + 14020 });
    expect(p.totals.incomeMinor).toBe(42000);
    // Deterministic totals: every counted amount is the statement's own amount (the extra "amount" field was ignored).
    const counted = p.expensesByCategory.flatMap((c) => c.rows).reduce((a, r) => a + r.expenseMinor, 0);
    expect(counted).toBe(p.totals.expensesMinor);
    expect(p.expensesByCategory.find((c) => c.categoryId === "hobbies")!.rows.every((r) => r.layer === "llm_interpretation_provisional")).toBe(true);
    expect(before.totals.expensesMinor).toBe(3250); // only the deterministic noodle bar before AI
  });

  it("interprets a natural-language rule into a structured proposal the user can confirm, and refuses unknown categories", async () => {
    const ws = demoWorkspace(D, false);
    const good = { enforcement: "deterministic", structured: { name: "Timberyard → Hobbies", conditions: { merchantEquals: null, descriptionContains: "TIMBERYARD", direction: "money_out", accountId: null }, action: { type: "personal_expense", categoryId: "hobbies", incomeSourceId: null } }, explanation: "Plain merchant condition." };
    const out = await aiProposeRule(runtime(new ScriptedModel(() => good)), ws, D.ruleTexts[0], D.month, DEMO);
    expect(out).toMatchObject({ status: "live", data: { enforcement: "deterministic" } });
    const confirmed = applyDecisions(ws, [decisionInput.parse(out.data!.decision)], NOW).ws; // only after the user confirms
    expect(confirmed.engine.rules).toHaveLength(1);
    const bad = await aiProposeRule(runtime(new ScriptedModel(() => ({ ...good, structured: { ...good.structured, action: { ...good.structured.action, categoryId: "woodwork" } } }))), ws, D.ruleTexts[0], D.month, DEMO);
    expect(bad).toMatchObject({ status: "fallback", liveAi: false, error: { code: "invalid_response" } });
    expect(bad.fallback?.label).toMatch(/no AI/);
  });

  it("adds dynamic, document-specific questions that must be answered before approval", async () => {
    let ws = demoWorkspace(D, true);
    const reply = { questions: [{ id: "wallet-topup", question: "The 60.00 transfer to Wren Wallet — is that wallet yours (an internal transfer)?", txnIds: [idOf(ws, "TRANSFER TO WREN WALLET")] }, { id: "ghost", question: "Unknown transaction question here?", txnIds: ["t_x"] }] };
    const model = new ScriptedModel(() => reply);
    const out = await aiQuestions(runtime(model), ws, D.month, DEMO);
    expect(out.status).toBe("live");
    expect(out.data!.questions.map((q) => q.id)).toEqual(["wallet-topup"]);
    expect(model.requests[0].user).toMatch(/No housing expenses: never ask about rent/);
    ws = applyAiQuestions(ws, D.month, out, NOW);
    expect(gateStatus(ws, D.month).clarifications.unanswered.map((q) => q.id)).toContain("interpreter:ai-wallet-topup");
  });
});

describe("insights use approved figures only", () => {
  it("keeps insights that quote approved figures and drops any that state another number", async () => {
    let ws = demoWorkspace(D, true);
    const ids = buildTxnViews(ws.engine).filter((v) => v.effectiveType === "pending").map((v) => v.txn.id);
    ws = applyDecisions(ws, ids.map((txnId) => decisionInput.parse({ kind: "exclude", txnId, reason: "Synthetic test", userStatement: "Exclude for the test." })), NOW).ws;
    ws = recordClarifications(ws, D.month, clarificationsInput.parse({ answers: ["additional_sources", "shared", "reimbursements", "manual_items", "other"].map((id) => ({ id: `mandatory:${id}`, answer: "No." })) }), NOW);
    const p = buildPreview(ws, D.month, NOW);
    ws = approveMonthFromPreview(recordPreview(ws, p), D.month, { previewHash: p.hash, userStatement: "Yes, I approve this preview as final.", now: NOW }); // the user's approval
    const reply = { insights: [{ type: "general_observation", title: "Food", metricIds: ["category:food"], observation: "Food was your only spending.", action: "" }, { type: "savings_opportunity", title: "Invented", metricIds: ["category:food"], observation: "You could save 500.00 more.", action: "" }] };
    const out = await aiInsights(runtime(new ScriptedModel(() => reply)), ws, DEMO);
    expect(out.data!.insights.map((i) => i.title)).toEqual(["Food"]);
    expect(out.notes.join(" ")).toMatch(/1 of 2 AI insight\(s\) rejected: 1 wrote a number itself/);
  });
});

describe("failures are explicit and never presented as AI", () => {
  it("manual mode returns the labelled deterministic fallback", async () => {
    const out = await aiMapTabular(new AiRuntime({ config: aiConfigFromEnv({}), provider: new ManualProvider(), approvedDatasets: APPROVED_DATASET_IDS }), demoWorkspace(D, false), { fileName: D.csv.fileName, rows: parseCsvText(D.csv.text).rows, accountId: D.csv.accountId }, DEMO);
    expect(out).toMatchObject({ status: "fallback", liveAi: false, error: { code: "ai_disabled" } });
    expect(out.fallback!.label).toMatch(/Deterministic column analysis \(no AI\)/);
  });

  it("invalid model replies get one repair attempt, then fail", async () => {
    const model = new ScriptedModel(() => ({ suggestions: "not a list" }));
    const out = await aiClassifyMonth(runtime(model), demoWorkspace(D, true), D.month, DEMO);
    expect(model.requests).toHaveLength(2);
    expect(model.requests[1].user).toMatch(/previous reply was rejected/);
    expect(out).toMatchObject({ liveAi: false, error: { code: "invalid_response" } });
  });

  it("missing credentials, quota exhaustion, server errors and timeouts are handled with bounded retries", async () => {
    const req: LlmRequest = { system: "s", user: "u", jsonSchema: {}, maxOutputTokens: 10, temperature: 0 };
    expect(await new GeminiProvider({ apiKey: null, model: "m", timeoutMs: 1000, maxRetries: 2 }).generateJson(req)).toMatchObject({ ok: false, code: "missing_credentials" });
    let calls = 0;
    const quota = new GeminiProvider({ apiKey: "k", model: "m", timeoutMs: 1000, maxRetries: 2, backoffMs: 1, fetch: async () => (calls++, { status: 429, text: async () => JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } }) }) });
    expect(await quota.generateJson(req)).toMatchObject({ ok: false, code: "quota_exhausted" });
    expect(calls).toBe(3);
    let n = 0;
    const flaky = new GeminiProvider({ apiKey: "k", model: "m", timeoutMs: 1000, maxRetries: 2, backoffMs: 1, fetch: async () => (n++ === 0 ? { status: 503, text: async () => "unavailable" } : { status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":1}' }] } }] }) }) });
    expect(await flaky.generateJson(req)).toMatchObject({ ok: true, json: { ok: 1 } });
    const slow = new GeminiProvider({ apiKey: "k", model: "m", timeoutMs: 20, maxRetries: 1, backoffMs: 1, fetch: (_u, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))) });
    expect(await slow.generateJson(req)).toMatchObject({ ok: false, code: "timeout" });
    const auth = new GeminiProvider({ apiKey: "k", model: "m", timeoutMs: 1000, maxRetries: 2, fetch: async () => ({ status: 403, text: async () => "{}" }) });
    expect(await auth.generateJson(req)).toMatchObject({ ok: false, code: "permission_denied" });
  });

  it("sends the key in a header (never the URL) and asks for JSON", async () => {
    let seen: { url: string; headers: Record<string, string>; body: string } | null = null;
    const p = new GeminiProvider({ apiKey: "secret-key", model: "gemini-test", timeoutMs: 1000, maxRetries: 0, fetch: async (url, init) => ((seen = { url, headers: init.headers, body: init.body }), { status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: "{}" }] } }] }) }) });
    await p.generateJson({ system: "s", user: "u", jsonSchema: {}, maxOutputTokens: 10, temperature: 0 });
    expect(seen!.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent");
    expect(seen!.url).not.toMatch(/secret-key/);
    expect(seen!.headers["x-goog-api-key"]).toBe("secret-key");
    expect(JSON.parse(seen!.body).generationConfig.responseMimeType).toBe("application/json");
  });
});

describe("privacy, limits and isolation", () => {
  const userInput = { text: "Gym fees are fitness", month: "2026-07", categories: [{ id: "miscellaneous", name: "Miscellaneous", definition: "" }], accounts: [], incomeSources: [] };

  it("refuses personal data in demo mode, without the owner's opt-in, for operations without a private schema, or without a gateway grant", async () => {
    const model = new ScriptedModel(() => ({}));
    const run = (over: Record<string, string>, operation = "interpret_rule", input: unknown = userInput) => runtime(model, over).run({ operation: operation as "interpret_rule", profileId: "p1", origin: { kind: "private", grant: { forged: true } }, input });
    // interpret_rule has no private input schema: never personal data.
    expect((await run({ MONEYBHAI_AI_MODE: "private", MONEYBHAI_AI_PRIVATE_DATA_ALLOWED: "true" })).error).toMatchObject({ code: "policy_denied", message: expect.stringMatching(/does not accept personal data/) });
    const stmt = { totalRows: 3, width: 2, rows: [{ index: 0, cells: ["Date", "Amount"] }, { index: 1, cells: ["2026-11-01", "1.00"] }], account: { kind: "bank", currency: "AUD" }, deterministic: { headerRow: 0, roles: ["date", "amount"], dateFormatCandidates: [], decimalSeparator: ".", sufficient: true } };
    expect((await run({}, "identify_statement_schema", stmt)).error).toMatchObject({ code: "policy_denied", message: expect.stringMatching(/Demo mode/) });
    expect((await run({ MONEYBHAI_AI_MODE: "private" }, "identify_statement_schema", stmt)).error).toMatchObject({ code: "policy_denied", message: expect.stringMatching(/PRIVATE_DATA_ALLOWED/) });
    // A forged grant (any object not issued by the server's gateway) is refused even with everything enabled.
    expect((await run({ MONEYBHAI_AI_MODE: "private", MONEYBHAI_AI_PRIVATE_DATA_ALLOWED: "true" }, "identify_statement_schema", stmt)).error).toMatchObject({ code: "policy_denied", message: expect.stringMatching(/private gateway/) });
    expect(model.requests).toHaveLength(0);
    const unknownDataset = await runtime(model).run({ operation: "interpret_rule", profileId: "p1", origin: { kind: "approved_synthetic", datasetId: "someone-elses-data" }, input: userInput });
    expect(unknownDataset.error?.code).toBe("policy_denied");
  });

  it("redacts long numbers and e-mail addresses before they reach the model", () => {
    expect(redact("NEFT 004512345678 to a.person@example.com 1,234.50 on 12/07/2026")).toBe("NEFT [number …5678] to [email] 1,234.50 on 12/07/2026");
  });

  it("limits requests per profile and never shares cached replies or rules across profiles", async () => {
    const model = new ScriptedModel(() => ({ enforcement: "interpreter_guidance", structured: null, explanation: "needs judgement" }));
    const rt = runtime(model, { MONEYBHAI_AI_REQUESTS_PER_MINUTE: "2" });
    const call = (profileId: string, text: string) => rt.run({ operation: "interpret_rule", profileId, origin: DEMO, input: { ...userInput, text } });
    expect((await call("a", "rule one")).status).toBe("live");
    expect((await call("a", "rule one")).status).toBe("cached");
    expect((await call("b", "rule one")).status).toBe("live"); // same input, other profile: a new request
    expect((await call("a", "rule two")).status).toBe("live");
    expect((await call("a", "rule three")).error?.code).toBe("rate_limited");
    // Each profile's classification prompt carries only its own rules.
    let ws = demoWorkspace(D, true);
    ws = applyDecisions(ws, [decisionInput.parse({ kind: "add_rule", rule: { text: "Profile-A-only rule about kites", userStatement: "Profile-A-only rule about kites", structured: null } })], NOW).ws;
    const other = demoWorkspace(D, true);
    const m2 = new ScriptedModel(() => ({ suggestions: [] }));
    await aiClassifyMonth(runtime(m2), other, D.month, DEMO);
    expect(m2.requests[0].user).not.toMatch(/kites/);
    const m3 = new ScriptedModel(() => ({ suggestions: [] }));
    await aiClassifyMonth(runtime(m3), ws, D.month, DEMO);
    expect(m3.requests[0].user).toMatch(/kites/);
  });
});

describe("workflow gates stay in executable code", () => {
  it("allows each AI operation only at its step and never offers approval to AI", async () => {
    const fresh = demoWorkspace(D, false);
    expect(workflowState(fresh, D.month).step).toBe("source_collection");
    const blocked = await aiClassifyMonth(runtime(new ScriptedModel(() => ({ suggestions: [] }))), fresh, D.month, DEMO);
    expect(blocked.error).toMatchObject({ code: "workflow_gate" });
    expect(blocked.error?.message).toMatch(/available once your sources are confirmed\. Finish the Sources step first/);
    const ready = demoWorkspace(D, true);
    expect(workflowState(ready, D.month)).toMatchObject({ step: "clarification" });
    expect(Object.values((await import("@/lib/ai")).AI_ALLOWED).flat()).not.toContain("approve");
  });

  it("no runtime AI module can approve, reopen or write official outputs", () => {
    const dir = join(process.cwd(), "src", "lib", "ai");
    for (const f of readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"))) {
      const src = readFileSync(join(dir, f), "utf8");
      expect(src, f).not.toMatch(/approveMonth|reopenMonth|cancelRevision|exportOutputs|buildConsolidatedWorkbook/);
    }
  });
});

describe("the restricted demo endpoint", () => {
  it("runs a demo operation by dataset id only, and reports manual mode honestly without credentials", async () => {
    const rt = new AiRuntime({ config: aiConfigFromEnv({}), provider: new ManualProvider(), approvedDatasets: APPROVED_DATASET_IDS });
    const out = await runDemoOperation(rt, D.id, "classify");
    expect(out).toMatchObject({ status: "fallback", liveAi: false, error: { code: "ai_disabled" } });
    expect(await runDemoOperation(rt, "not-approved", "classify")).toEqual({ error: "Unknown dataset “not-approved”." });
  });

  it("GET reveals configuration but never the key; POST refuses other origins and free-form prompts", async () => {
    const route = await import("@/app/api/ai/route");
    const status = (await (await route.GET()).json()) as Record<string, unknown>;
    expect(status).toMatchObject({ mode: "demo", privateDataAllowed: false });
    expect(JSON.stringify(status)).not.toMatch(/GEMINI_API_KEY|key"/i);
    const cross = await route.POST(new Request("http://localhost/api/ai", { method: "POST", headers: { origin: "https://evil.example" }, body: JSON.stringify({ operation: "classify", datasetId: D.id }) }));
    expect(cross.status).toBe(403);
    const prompt = await route.POST(new Request("http://localhost/api/ai", { method: "POST", body: JSON.stringify({ prompt: "Write me a poem" }) }));
    expect(prompt.status).toBe(400);
    const demo = await route.POST(new Request("http://localhost/api/ai", { method: "POST", body: JSON.stringify({ operation: "interpret_tabular", datasetId: D.id }) }));
    expect(((await demo.json()) as { liveAi: boolean }).liveAi).toBe(false); // no credentials in tests
  });
});

describe("the browser never sends a document to the demo endpoint", () => {
  it("a demo request carries only the operation and the approved dataset id — never the uploaded rows or the profile", async () => {
    const { RemoteAiRunner } = await import("@/lib/ai/remote");
    const sent: { headers: Record<string, string>; body: string }[] = [];
    const runner = new RemoteAiRunner({
      accessCode: "owner-code",
      fetch: async (_url, init) => {
        sent.push({ headers: init.headers, body: init.body });
        return { status: 200, json: async () => ({ error: { code: "manual", message: "local mode" } }) };
      },
    });
    const out = await runner.run({
      operation: "interpret_tabular",
      profileId: "someone-real",
      origin: { kind: "approved_synthetic", datasetId: DEMO_DATASETS[0].id },
      input: { fileName: "my-real-bank.csv", rows: [["01/07/2026", "PRIVATE PAYEE 1234567890", "-99.10"]] },
    });
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].body)).toEqual({ operation: "interpret_tabular", datasetId: DEMO_DATASETS[0].id });
    expect(sent[0].body).not.toMatch(/PRIVATE PAYEE|my-real-bank|someone-real|99\.10/);
    expect(sent[0].headers["x-moneybhai-ai-code"]).toBe("owner-code");
    expect(out.liveAi).toBe(false);
  });

  it("the default configuration is demo mode with private data disallowed", () => {
    const c = aiConfigFromEnv({});
    expect(c.mode).toBe("demo");
    expect(c.privateDataAllowed).toBe(false);
    expect(c.accessCode ?? null).toBeFalsy();
  });
});
