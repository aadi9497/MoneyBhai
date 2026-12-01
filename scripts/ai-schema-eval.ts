/**
 * Phase 1B.1 LIVE evaluation: real Gemini calls on the approved synthetic fixtures.
 *
 * Production path, unchanged: the browser-side structural context of the actual file
 * → the server's canonical rebuild and exact verification (fixture-verifier) → the AI
 * runtime → the real Gemini adapter with the platform's real fetch. A fresh runtime per
 * fixture (no cache), no mocks, no fallback, no earlier evidence reused.
 *
 * Spending limits: the adapter makes NO transport retries; the runtime makes at most one
 * repair request per fixture (so at most 16 requests). A running cost estimate at Google's
 * paid-tier list price (USD 0.25 / 1M input, 1.50 / 1M output incl. thinking) stops the run
 * before a fixture whose worst case could exceed --max-usd (default 0.05).
 *
 * Scoring, per fixture:
 *  - raw model interpretation (header row, column roles, amount mode, date format, decimal
 *    separator, currency, indicator values) against the acceptable answers;
 *  - ambiguities: did the model flag them, and did MoneyBhai ask;
 *  - after LEGITIMATE confirmations — each question answered as a careful user would answer
 *    it from the file's ground truth; a question with no truthful option stays unanswered
 *    (the fixture then fails; nothing is defaulted) — every transaction is compared with the
 *    hand-written expectation: source row, transaction date, signed amount (direction),
 *    description, currency, inclusion; then the aggregate reconciliation;
 *  - privacy: the exact model-bound prompt is recorded and scanned.
 *
 * Run: npm run ai:schema-eval:proxy -- --out <file.json>   (Claude cloud environment)
 *      npm run ai:schema-eval -- --out <file.json>         (GEMINI_API_KEY in .env.local)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APPROVED_DATASET_IDS, AiRuntime, GeminiProvider, aiConfigFromEnv, aiIdentifyStatementSchema, describeAiResult, providerFromConfig, type LlmProvider, type LlmRequest, type LlmResult, type StatementSchemaReply } from "@/lib/ai";
import { verifyFixtureInput } from "@/lib/ai/server/fixture-verifier";
import { parseCsvText } from "@/lib/finance/csv";
import { finaliseMapping, reconcileNormalisation, verifyProposal, type ProposalVerification, type RequiredConfirmation } from "@/lib/finance/schema-proposal";
import { createWorkspace, onboardingInput } from "@/lib/reconciliation";
import { buildApprovedFixtures } from "./generate-approved-fixtures";

const DIR = "fixtures/synthetic/statement-schemas";
const arg = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const fromProxy = process.argv.includes("--key-from-proxy");
const outPath = arg("--out");
const MAX_USD = Number(arg("--max-usd") ?? "0.05");
/** --only a.csv,b.csv: run just these fixtures (e.g. to retry ones the provider failed to answer). */
const ONLY = arg("--only")?.split(",").map((x) => x.trim()).filter(Boolean) ?? null;
/** --already-usd: spending of an earlier run in the same evaluation, counted against the cap. */
const ALREADY = Number(arg("--already-usd") ?? "0");
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PRICE = { input: 0.25 / 1e6, output: 1.5 / 1e6 };
if (fromProxy && process.env.NODE_USE_ENV_PROXY !== "1") {
  console.log("NOT RUN: --key-from-proxy needs NODE_USE_ENV_PROXY=1 (Node's fetch otherwise bypasses the injecting proxy).");
  process.exit(2);
}
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const config = aiConfigFromEnv(fromProxy ? { ...process.env, MONEYBHAI_AI_PROVIDER: "gemini", GEMINI_API_KEY: "" } : process.env);
const base = providerFromConfig(config);
// No transport retries: every request is a deliberate one (an initial call or the runtime's single repair).
const real = fromProxy
  ? new GeminiProvider({ apiKey: null, keyFromProxy: true, model: config.geminiModel, timeoutMs: 45_000, maxRetries: 0 })
  : base instanceof GeminiProvider ? new GeminiProvider({ apiKey: config.geminiApiKey, model: config.geminiModel, timeoutMs: 45_000, maxRetries: 0 }) : null;
if (!real) {
  console.log("LIVE EVALUATION NOT RUN: no live provider configured (MONEYBHAI_AI_PROVIDER=gemini and GEMINI_API_KEY, or --key-from-proxy). Nothing was sent.");
  process.exit(2);
}

type Usage = { inputTokens?: number | null; outputTokens?: number | null; thinkingTokens?: number | null };
type Call = { ok: boolean; code?: string; httpStatus?: number | null; servedModel?: string | null; responseId?: string | null; usage?: Usage; latencyMs?: number | null; userPrompt: string };
const costOf = (u?: Usage) => (u?.inputTokens ?? 0) * PRICE.input + ((u?.outputTokens ?? 0) + (u?.thinkingTokens ?? 0)) * PRICE.output;

/** Records the provider's own evidence and the exact model-bound prompt for each call (pass-through). */
class Recorder implements LlmProvider {
  readonly name = "gemini";
  readonly live = true;
  calls: Call[] = [];
  system = "";
  constructor(private readonly inner: GeminiProvider) {}
  get model() {
    return this.inner.model;
  }
  async generateJson(req: LlmRequest): Promise<LlmResult> {
    this.system = req.system;
    const r = await this.inner.generateJson(req);
    this.calls.push(r.ok ? { ok: true, servedModel: r.servedModel, responseId: r.responseId, usage: r.usage, latencyMs: r.latencyMs ?? null, userPrompt: req.user } : { ok: false, code: r.code, httpStatus: r.httpStatus ?? null, latencyMs: r.latencyMs ?? null, userPrompt: req.user });
    return r;
  }
}

interface Fixture {
  file: string;
  country: string;
  account: { kind: string; currency: string };
  roles: Record<string, string[]>;
  ideal: StatementSchemaReply;
  expect: { amountMode: string; dateFormat: string; decimalSeparator: string; positiveMeans: string | null; transactions: number; moneyInMinor: number; moneyOutMinor: number };
  rows: { currency: string; transactions: { row: number; txnDate: string; postingDate: string | null; valueDate: string | null; amountMinor: number; description: string }[]; notTransactions: { row: number }[] };
}
const all = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as { fixtures: Fixture[] };
const expected = { fixtures: ONLY ? all.fixtures.filter((f) => ONLY.includes(f.file)) : all.fixtures };
const approved = buildApprovedFixtures();
const MODE = { signed: "signed", debit_credit: "debit_credit", unsigned_direction: "amount_with_indicator" } as const;
const norm = (s: string) => s.trim().toUpperCase();

/** The column that truly holds the transaction date (the booking date when the file has no purchase date). */
const truthTxnColumn = (f: Fixture) => (f.ideal.columns.find((c) => c.role === "transaction_date") ?? f.ideal.columns.find((c) => c.role === "posting_date"))!.index;

/** What a careful user answers, from the file's ground truth. null = no truthful option offered (left unanswered). */
function truthfulAnswer(c: RequiredConfirmation, f: Fixture, v: ProposalVerification): string | null {
  const has = (value: string) => (c.options.some((o) => o.value === value) ? value : null);
  const notTxn = new Set(f.rows.notTransactions.map((r) => r.row));
  switch (c.topic) {
    case "date_format": return has(f.expect.dateFormat);
    case "sign": return f.expect.positiveMeans ? has(f.expect.positiveMeans) : null;
    case "number_format": return has(f.expect.decimalSeparator);
    case "posting_date": return v.mapping.postingDateColumn === truthTxnColumn(f) ? has("yes") : null;
    case "date_role": return v.mapping.dateColumn === truthTxnColumn(f) ? has("as_proposed") : has(`col:${truthTxnColumn(f)}`);
    case "indicator_values": {
      const truth = { out: f.ideal.amountConvention.indicatorMoneyOut.map(norm).sort(), in: f.ideal.amountConvention.indicatorMoneyIn.map(norm).sort() };
      const got = { out: (v.mapping.directionValues?.out ?? []).map(norm).sort(), in: (v.mapping.directionValues?.in ?? []).map(norm).sort() };
      return JSON.stringify(truth) === JSON.stringify(got) ? has("yes") : null;
    }
    case "exclusions": return v.exclusions.every((e) => notTxn.has(e.rowIndex)) ? has("yes") : null;
    case "row_type": return notTxn.has(Number(c.id.slice(4))) ? has("exclude") : has("keep");
    case "currency": return has(f.account.currency);
    case "ai_question": return has("checked");
  }
}

/** Patterns that must never appear in a model-bound prompt. */
const LEAKS: [string, RegExp][] = [
  ["5+ digit run (account, card or reference number)", /\d{5,}/],
  ["account suffix", /(?:…|\.{2,}|[Xx*]{2,})\s?\d/],
  ["e-mail or payment handle", /@/],
  ["IBAN", /\b[A-Z]{2}\d{2}[A-Z0-9]{10,}/],
  ["synthetic identity text or raw handle", /SYNTHETIC TEST CUSTOMER|XXXXXXXX|chaiwala@|freshmart@/i],
  ["credential", /AIza|x-goog-api-key|Bearer |owner-code/i],
];

console.log(`Provider: gemini · model: ${real.model} · key: ${fromProxy ? "injected by the network proxy" : "GEMINI_API_KEY"} · fixtures: ${expected.fixtures.length} · spending cap USD ${MAX_USD}\n`);
const report: Record<string, unknown>[] = [];
let spent = ALREADY;
let stoppedForBudget = false;
const WORST_FIXTURE = 2 * (4_000 * PRICE.input + 4_096 * PRICE.output); // initial + one repair at maximum output
for (const f of expected.fixtures) {
  if (spent + WORST_FIXTURE > MAX_USD) {
    console.log(`STOPPED before ${f.file}: the worst case for the next fixture could exceed the USD ${MAX_USD} cap (spent ≈ USD ${spent.toFixed(4)}).`);
    stoppedForBudget = true;
    break;
  }
  if (report.length) await pause(3_000); // spread requests out; the provider was intermittently overloaded
  const recorder = new Recorder(real);
  const rt = new AiRuntime({ config, provider: recorder, approvedDatasets: APPROVED_DATASET_IDS, fixtureVerifier: verifyFixtureInput });
  const ws = createWorkspace(onboardingInput.parse({ profile: { id: "eval-profile", alias: "Synthetic evaluation", country: f.country === "??" ? "US" : f.country, baseCurrency: f.account.currency, timezone: "UTC", sharedHousing: false, cashPolicy: "withdrawal_expense", housingExpenses: [] }, accounts: [{ id: "acct", alias: "Synthetic account", kind: f.account.kind, currency: f.account.currency, institution: "Fictional bank", last4: null, documentTypes: ["CSV"] }], userStatement: "Synthetic evaluation." }), "2026-11");
  const rows = parseCsvText(readFileSync(join(DIR, f.file), "utf8")).rows;
  const out = await aiIdentifyStatementSchema(rt, ws, { rows, accountId: "acct", sha256: approved.find((a) => a.fileName === f.file)!.sha256 });
  spent += recorder.calls.reduce((s, c) => s + costOf(c.usage), 0);
  const view = describeAiResult(out);
  const leaks = recorder.calls.flatMap((c) => LEAKS.filter(([, re]) => re.test(c.userPrompt)).map(([name]) => name));
  const line: Record<string, unknown> = { file: f.file, result: view.label, status: out.status, liveAi: out.liveAi, requests: recorder.calls.length, repairs: Math.max(0, recorder.calls.length - 1), calls: recorder.calls, privacyLeaks: [...new Set(leaks)] };
  if (!out.data) {
    line.error = out.error;
    console.log(`✗ ${f.file}: ${view.label} (${out.error?.code}) · requests ${recorder.calls.length}`);
    report.push(line);
    continue;
  }
  const p = out.data;
  const roleOf = (i: number) => p.columns.find((c) => c.index === i)?.role ?? "ignore";
  const roleMisses = Object.entries(f.roles).filter(([i, ok]) => !ok.includes(roleOf(Number(i)))).map(([i, ok]) => `col ${i} (${f.ideal.columns.find((c) => c.index === Number(i))?.header}): ${roleOf(Number(i))}, expected ${ok.join("/")}`);
  const v = verifyProposal(rows, p, { accountCurrency: f.account.currency, accountKind: f.account.kind });
  const dateAmbiguous = v.dateFormatCandidates.length > 1;
  const statedCurrency = f.ideal.currency.code;
  const raw = {
    headerRow: p.headerRowIndex === f.ideal.headerRowIndex,
    columnRoles: roleMisses.length === 0,
    amountMode: p.amount.mode === MODE[f.expect.amountMode as keyof typeof MODE],
    // An ambiguous date order is correct only if the model says it is uncertain or asks.
    dateFormat: dateAmbiguous ? p.date.format === "uncertain" || p.ambiguities.some((a) => a.topic === "date_format") : p.date.format === f.expect.dateFormat,
    decimalSeparator: p.number.decimalSeparator === f.expect.decimalSeparator,
    currency: statedCurrency ? p.currency.code === statedCurrency : !p.currency.code || p.currency.code === f.account.currency,
    indicator: f.expect.amountMode !== "unsigned_direction" || JSON.stringify(p.amount.indicatorValues && { o: p.amount.indicatorValues.moneyOut.map(norm), i: p.amount.indicatorValues.moneyIn.map(norm) }) === JSON.stringify({ o: f.ideal.amountConvention.indicatorMoneyOut.map(norm), i: f.ideal.amountConvention.indicatorMoneyIn.map(norm) }),
  };
  const rawOk = Object.values(raw).every(Boolean);

  // Legitimate confirmations only.
  const answers: Record<string, string> = {};
  const unanswerable: string[] = [];
  for (const c of v.confirmations) {
    const a = truthfulAnswer(c, f, v);
    if (a === null) unanswerable.push(`${c.topic}: ${c.question}`);
    else answers[c.id] = a;
  }
  const fin = finaliseMapping(v, answers);
  const rec = fin.ok ? reconcileNormalisation(rows, fin.value.mapping, f.account.currency, new Set(fin.value.excludedRowIndices)) : null;
  const headerRow = fin.ok ? fin.value.mapping.headerRow : 0;
  const got = rec ? rec.result.rows.map((d) => ({ row: headerRow + d.rowRef, txnDate: d.txnDate, postingDate: d.postingDate, valueDate: d.valueDate ?? null, amountMinor: d.amountMinor, description: d.description, currency: d.currency })) : [];
  const included = new Set(got.map((g) => g.row));
  const notTxnGot = rows.map((_, i) => i).filter((i) => i > headerRow && !included.has(i) && rows[i].some((c) => c.trim()));
  const rowMisses = rec
    ? f.rows.transactions.flatMap((e) => {
        const a = got.find((g) => g.row === e.row);
        if (!a) return [`row ${e.row} missing`];
        return (["txnDate", "amountMinor", "description"] as const).filter((k) => a[k] !== e[k]).map((k) => `row ${e.row} ${k}: ${a[k]} ≠ ${e[k]}`).concat(a.currency !== f.rows.currency ? [`row ${e.row} currency: ${a.currency} ≠ ${f.rows.currency}`] : []);
      }).concat(got.filter((g) => !f.rows.transactions.some((e) => e.row === g.row)).map((g) => `row ${g.row}: unexpected transaction`))
        .concat(JSON.stringify(notTxnGot) === JSON.stringify(f.rows.notTransactions.map((r) => r.row)) ? [] : [`non-transaction rows ${JSON.stringify(notTxnGot)} ≠ ${JSON.stringify(f.rows.notTransactions.map((r) => r.row))}`])
    : ["not usable"];
  // Posting/value dates: compared where the model's final date roles match the expected ones (date-role fidelity, reported separately).
  const dateFieldMisses = rec ? f.rows.transactions.flatMap((e) => { const a = got.find((g) => g.row === e.row); return a ? (["postingDate", "valueDate"] as const).filter((k) => a[k] !== e[k]).map((k) => `row ${e.row} ${k}: ${a[k]} ≠ ${e[k]}`) : []; }) : [];
  const rowLevelOk = !!rec && rowMisses.length === 0;
  const aggregateOk = !!rec && rec.transactions === f.expect.transactions && rec.moneyInMinor === f.expect.moneyInMinor && rec.moneyOutMinor === f.expect.moneyOutMinor && rec.everyRowAccountedFor && rec.amountsMatchSource && rec.unreadableRows === 0;
  const ev = recorder.calls.at(-1);
  const usage = recorder.calls.reduce((s, c) => ({ inputTokens: s.inputTokens + (c.usage?.inputTokens ?? 0), outputTokens: s.outputTokens + (c.usage?.outputTokens ?? 0), thinkingTokens: s.thinkingTokens + (c.usage?.thinkingTokens ?? 0) }), { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 });
  Object.assign(line, {
    servedModel: ev?.servedModel ?? null,
    responseIds: recorder.calls.map((c) => c.responseId ?? null),
    latencyMs: recorder.calls.map((c) => c.latencyMs ?? null),
    usage,
    estimatedUsd: Number(recorder.calls.reduce((s, c) => s + costOf(c.usage), 0).toFixed(6)),
    proposal: p,
    raw, rawOk, roleMisses,
    modelFlagged: p.ambiguities.map((a) => a.topic),
    moneyBhaiAsked: v.confirmations.map((c) => c.topic),
    overruled: v.rejectedClaims,
    blockers: v.blockers,
    answers, unanswerable,
    rowLevelOk, rowMisses, dateFieldMisses,
    aggregateOk,
    reconciliation: rec && { transactions: rec.transactions, moneyInMinor: rec.moneyInMinor, moneyOutMinor: rec.moneyOutMinor, everyRowAccountedFor: rec.everyRowAccountedFor, amountsMatchSource: rec.amountsMatchSource, balanceCheck: rec.balanceCheck },
  });
  const dates = p.columns.filter((c) => ["transaction_date", "posting_date", "value_date"].includes(c.role)).map((c) => `${c.header}=${c.role.replace("_date", "")}`).join(", ");
  console.log(`${rawOk ? "✓" : "✗"} raw · ${rowLevelOk ? "✓" : "✗"} rows · ${aggregateOk ? "✓" : "✗"} totals  ${f.file}: ${view.label} · served ${ev?.servedModel ?? "—"} · ${line.latencyMs} ms · tokens ${usage.inputTokens}/${usage.outputTokens}${usage.thinkingTokens ? `/${usage.thinkingTokens}` : ""} · requests ${recorder.calls.length}`);
  console.log(`   dates: ${dates} · amounts: ${p.amount.mode}${p.amount.indicatorValues ? ` (out ${p.amount.indicatorValues.moneyOut.join("/")}, in ${p.amount.indicatorValues.moneyIn.join("/")})` : ""}${p.amount.mode === "signed" ? ` positive=${p.amount.positiveMeans}` : ""} · date format ${p.date.format} · decimal “${p.number.decimalSeparator}” · currency ${p.currency.code || "not stated"} (${p.currency.source})`);
  console.log(`   raw: ${Object.entries(raw).map(([k, b]) => `${k}:${b ? "ok" : "MISS"}`).join(" ")}${roleMisses.length ? ` · ${roleMisses.join("; ")}` : ""}`);
  console.log(`   model flagged [${p.ambiguities.map((a) => a.topic).join(", ")}] · MoneyBhai asked [${v.confirmations.map((c) => c.topic).join(", ")}] · answers ${JSON.stringify(answers)}${unanswerable.length ? ` · UNANSWERABLE: ${unanswerable.join("; ")}` : ""} · overruled ${v.rejectedClaims.length} · blockers ${v.blockers.length}`);
  console.log(`   rows: ${rowMisses.length ? rowMisses.slice(0, 6).join("; ") : `all ${f.rows.transactions.length} transactions + ${f.rows.notTransactions.length} non-transaction rows match`}${dateFieldMisses.length ? ` · date-role fidelity: ${dateFieldMisses.length} posting/value field(s) differ` : ""} · totals: ${rec ? `${rec.transactions} txns, in ${rec.moneyInMinor}, out ${rec.moneyOutMinor}` : "—"}${line.privacyLeaks && (line.privacyLeaks as string[]).length ? ` · PRIVACY: ${(line.privacyLeaks as string[]).join(", ")}` : ""}`);
  report.push(line);
}
const calls = report.flatMap((r) => r.calls as Call[]);
const totals = {
  fixturesRun: report.length,
  requests: calls.length,
  repairs: report.reduce((s, r) => s + ((r.repairs as number) ?? 0), 0),
  inputTokens: calls.reduce((s, c) => s + (c.usage?.inputTokens ?? 0), 0),
  outputTokens: calls.reduce((s, c) => s + (c.usage?.outputTokens ?? 0), 0),
  thinkingTokens: calls.reduce((s, c) => s + (c.usage?.thinkingTokens ?? 0), 0),
  estimatedUsdAtPaidTier: Number(spent.toFixed(6)),
  rawCorrect: report.filter((r) => r.rawOk).length,
  rowLevelCorrect: report.filter((r) => r.rowLevelOk).length,
  aggregateCorrect: report.filter((r) => r.aggregateOk).length,
  privacyLeaks: report.flatMap((r) => r.privacyLeaks as string[]).length,
  stoppedForBudget,
};
console.log(`\nraw ${totals.rawCorrect}/${expected.fixtures.length} · rows ${totals.rowLevelCorrect}/${expected.fixtures.length} · totals ${totals.aggregateCorrect}/${expected.fixtures.length} · ${totals.requests} request(s) (${totals.repairs} repair) · ${totals.inputTokens} in + ${totals.outputTokens} out${totals.thinkingTokens ? ` + ${totals.thinkingTokens} thinking` : ""} tokens · ≈ USD ${totals.estimatedUsdAtPaidTier} at paid-tier prices · privacy findings ${totals.privacyLeaks}`);
if (outPath) writeFileSync(outPath, JSON.stringify({ ranAt: new Date().toISOString(), model: real.model, prices: PRICE, systemPrompt: report.length ? "see src/lib/ai/statement-schema.ts (SYSTEM)" : null, fixtures: report, totals }, null, 1));
process.exit(totals.rowLevelCorrect === expected.fixtures.length && totals.privacyLeaks === 0 && !stoppedForBudget ? 0 : 1);
