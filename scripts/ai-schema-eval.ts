/**
 * Phase 1B.1 LIVE evaluation: real Gemini calls on the approved synthetic fixtures.
 *
 * Each fixture goes through the production path: the browser-side structural
 * context of the actual file → the server's fixture verifier (row-by-row
 * allowlist) → the AI runtime → the real Gemini adapter with the platform's real
 * fetch. No cache (a fresh runtime per run), no mocks, no fallback. The model's
 * proposal is scored against the acceptable answers in expected.json, then
 * verified against the whole file, finalised with the evaluation's scripted user
 * answers, applied deterministically and reconciled.
 *
 * One model request per fixture (plus at most one repair request if a reply
 * fails validation). Synthetic data only.
 *
 * Run: npm run ai:schema-eval -- --key-from-proxy   (Claude cloud environment)
 *      npm run ai:schema-eval                        (GEMINI_API_KEY in .env.local)
 *      add --out <file.json> to save the evidence.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APPROVED_DATASET_IDS, AiRuntime, GeminiProvider, aiConfigFromEnv, aiIdentifyStatementSchema, describeAiResult, providerFromConfig, type LlmProvider, type LlmRequest, type LlmResult, type StatementSchemaReply } from "@/lib/ai";
import { verifyFixtureInput } from "@/lib/ai/server/fixture-verifier";
import { parseCsvText } from "@/lib/finance/csv";
import { finaliseMapping, reconcileNormalisation, verifyProposal } from "@/lib/finance/schema-proposal";
import { createWorkspace, onboardingInput } from "@/lib/reconciliation";
import { buildApprovedFixtures } from "./generate-approved-fixtures";

const DIR = "fixtures/synthetic/statement-schemas";
const fromProxy = process.argv.includes("--key-from-proxy");
const outPath = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : null;
if (fromProxy && process.env.NODE_USE_ENV_PROXY !== "1") {
  console.log("NOT RUN: --key-from-proxy needs NODE_USE_ENV_PROXY=1 (Node's fetch otherwise bypasses the injecting proxy).");
  process.exit(2);
}
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const config = aiConfigFromEnv(fromProxy ? { ...process.env, MONEYBHAI_AI_PROVIDER: "gemini", GEMINI_API_KEY: "" } : process.env);
const real = fromProxy ? new GeminiProvider({ apiKey: null, keyFromProxy: true, model: config.geminiModel, timeoutMs: 45_000, maxRetries: 1 }) : providerFromConfig(config);
if (!(real instanceof GeminiProvider)) {
  console.log("LIVE EVALUATION NOT RUN: no live provider configured (MONEYBHAI_AI_PROVIDER=gemini and GEMINI_API_KEY, or --key-from-proxy). Nothing was sent.");
  process.exit(2);
}

/** Records the provider's own evidence for each call (a pass-through around the real adapter). */
class Recorder implements LlmProvider {
  readonly name = "gemini";
  readonly live = true;
  calls: { ok: boolean; code?: string; servedModel?: string | null; responseId?: string | null; usage?: unknown; latencyMs?: number | null; requestChars: number }[] = [];
  constructor(private readonly inner: GeminiProvider) {}
  get model() {
    return this.inner.model;
  }
  async generateJson(req: LlmRequest): Promise<LlmResult> {
    const r = await this.inner.generateJson(req);
    this.calls.push(r.ok ? { ok: true, servedModel: r.servedModel, responseId: r.responseId, usage: r.usage, latencyMs: r.latencyMs ?? null, requestChars: req.system.length + req.user.length } : { ok: false, code: r.code, latencyMs: r.latencyMs ?? null, requestChars: req.system.length + req.user.length });
    return r;
  }
}

interface Fixture {
  file: string;
  country: string;
  account: { kind: string; currency: string };
  roles: Record<string, string[]>;
  ideal: StatementSchemaReply;
  answers: Record<string, string>;
  expect: { amountMode: string; dateFormat: string; decimalSeparator: string; positiveMeans: string | null; confirmations: string[]; excludedRows: number[]; transactions: number; moneyInMinor: number; moneyOutMinor: number };
  rows: { currency: string; transactions: { row: number; txnDate: string; amountMinor: number; description: string }[]; notTransactions: { row: number }[] };
}
const expected = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as { fixtures: Fixture[] };
const approved = buildApprovedFixtures();
const MODE = { signed: "signed", debit_credit: "debit_credit", unsigned_direction: "amount_with_indicator" } as const;

console.log(`Provider: gemini · model: ${real.model} · key: ${fromProxy ? "injected by the network proxy" : "GEMINI_API_KEY"} · fixtures: ${expected.fixtures.length}\n`);
const report: unknown[] = [];
let pass = 0;
for (const f of expected.fixtures) {
  const recorder = new Recorder(real);
  const rt = new AiRuntime({ config, provider: recorder, approvedDatasets: APPROVED_DATASET_IDS, fixtureVerifier: verifyFixtureInput });
  const ws = createWorkspace(onboardingInput.parse({ profile: { id: "eval-profile", alias: "Synthetic evaluation", country: f.country === "??" ? "US" : f.country, baseCurrency: f.account.currency, timezone: "UTC", sharedHousing: false, cashPolicy: "withdrawal_expense", housingExpenses: [] }, accounts: [{ id: "acct", alias: "Synthetic account", kind: f.account.kind, currency: f.account.currency, institution: "Fictional bank", last4: null, documentTypes: ["CSV"] }], userStatement: "Synthetic evaluation." }), "2026-11");
  const rows = parseCsvText(readFileSync(join(DIR, f.file), "utf8")).rows;
  const started = Date.now();
  const out = await aiIdentifyStatementSchema(rt, ws, { rows, accountId: "acct", sha256: approved.find((a) => a.fileName === f.file)!.sha256 });
  const wall = Date.now() - started;
  const view = describeAiResult(out);
  const line: Record<string, unknown> = { file: f.file, result: view.label, status: out.status, liveAi: out.liveAi, calls: recorder.calls, wallMs: wall };
  if (!out.data) {
    line.error = out.error?.code;
    console.log(`✗ ${f.file}: ${view.label} (${out.error?.code})`);
    report.push(line);
    continue;
  }
  const p = out.data;
  const roleOf = (i: number) => p.columns.find((c) => c.index === i)?.role ?? "ignore";
  const roleMisses = Object.entries(f.roles).filter(([i, ok]) => !ok.includes(roleOf(Number(i)))).map(([i, ok]) => `col ${i}: ${roleOf(Number(i))} (expected ${ok.join("/")})`);
  const dateNeedsUser = f.expect.confirmations.includes("date_format");
  const dateOk = dateNeedsUser ? true : p.date.format === f.expect.dateFormat;
  const statedCurrency = f.ideal.currency.code;
  const currencyOk = statedCurrency ? p.currency.code === statedCurrency : !p.currency.code || p.currency.code === f.account.currency;
  const flagged = (topic: "date_format" | "sign_convention") => p.ambiguities.some((a) => a.topic === topic) || (topic === "date_format" ? p.date.format === "uncertain" : p.amount.positiveMeans === "uncertain");
  const ambiguityNotes = [...(dateNeedsUser && !flagged("date_format") ? ["did not flag the ambiguous date format (MoneyBhai still asks)"] : []), ...(f.expect.confirmations.includes("sign") && !flagged("sign_convention") && p.amount.positiveMeans !== f.expect.positiveMeans ? ["sign not flagged and not the expected one (MoneyBhai still asks)"] : [])];
  const scores = {
    headerRow: p.headerRowIndex === f.ideal.headerRowIndex,
    roles: roleMisses.length === 0,
    amountMode: p.amount.mode === MODE[f.expect.amountMode as keyof typeof MODE],
    dateFormat: dateOk,
    decimalSeparator: p.number.decimalSeparator === f.expect.decimalSeparator,
    currency: currencyOk,
    indicator: f.expect.amountMode !== "unsigned_direction" || JSON.stringify(p.amount.indicatorValues) === JSON.stringify({ moneyOut: f.ideal.amountConvention.indicatorMoneyOut, moneyIn: f.ideal.amountConvention.indicatorMoneyIn }),
  };
  const v = verifyProposal(rows, p, { accountCurrency: f.account.currency, accountKind: f.account.kind });
  const answers = { ...f.answers, ...Object.fromEntries(v.confirmations.filter((c) => !(c.id in f.answers)).map((c) => [c.id, c.topic === "row_type" ? "keep" : c.topic === "exclusions" ? "yes" : (c.options[0]?.value ?? "")])) };
  const fin = finaliseMapping(v, answers);
  const rec = fin.ok ? reconcileNormalisation(rows, fin.value.mapping, f.account.currency, new Set(fin.value.excludedRowIndices)) : null;
  // Transaction level: every expected row with its date, signed amount, description and currency; nothing extra.
  const got = rec ? rec.result.rows.map((d) => ({ row: (fin.ok ? fin.value.mapping.headerRow : 0) + d.rowRef, txnDate: d.txnDate, amountMinor: d.amountMinor, description: d.description, currency: d.currency })) : [];
  const rowMisses = f.rows.transactions.flatMap((e) => {
    const a = got.find((g) => g.row === e.row);
    if (!a) return [`row ${e.row} missing`];
    return (["txnDate", "amountMinor", "description"] as const).filter((k) => a[k] !== e[k]).map((k) => `row ${e.row} ${k} ${a[k]}≠${e[k]}`).concat(a.currency !== f.rows.currency ? [`row ${e.row} currency`] : []);
  }).concat(got.filter((g) => !f.rows.transactions.some((e) => e.row === g.row)).map((g) => `row ${g.row} unexpected`));
  const outcomeOk = rowMisses.length === 0 && !!rec && rec.transactions === f.expect.transactions && rec.moneyInMinor === f.expect.moneyInMinor && rec.moneyOutMinor === f.expect.moneyOutMinor && rec.everyRowAccountedFor && rec.amountsMatchSource && rec.unreadableRows === 0;
  const ok = Object.values(scores).every(Boolean) && v.blockers.length === 0 && outcomeOk;
  if (ok) pass++;
  Object.assign(line, { rowMisses, scores, roleMisses, ambiguityNotes, aiAmbiguities: p.ambiguities, aiRows: p.rows, blockers: v.blockers, rejectedClaims: v.rejectedClaims, confirmationsAsked: v.confirmations.map((c) => c.topic), reconciliation: rec && { transactions: rec.transactions, moneyInMinor: rec.moneyInMinor, moneyOutMinor: rec.moneyOutMinor, everyRowAccountedFor: rec.everyRowAccountedFor, amountsMatchSource: rec.amountsMatchSource, balanceCheck: rec.balanceCheck }, proposal: p, pass: ok });
  const ev = recorder.calls.at(-1);
  const u = (ev?.usage ?? {}) as { inputTokens?: number; outputTokens?: number; thinkingTokens?: number | null };
  console.log(`${ok ? "✓" : "✗"} ${f.file}: ${view.label} · served ${ev?.servedModel ?? "—"} · ${ev?.latencyMs ?? "—"} ms · tokens ${u.inputTokens ?? "—"}/${u.outputTokens ?? "—"}${u.thinkingTokens ? `/${u.thinkingTokens}` : ""} · calls ${recorder.calls.length}`);
  console.log(`   scores ${Object.entries(scores).map(([k, b]) => `${k}:${b ? "ok" : "MISS"}`).join(" ")}${roleMisses.length ? ` · ${roleMisses.join("; ")}` : ""}`);
  console.log(`   asked the user: [${v.confirmations.map((c) => c.topic).join(", ")}] · overruled: ${v.rejectedClaims.length} · blockers: ${v.blockers.length}${ambiguityNotes.length ? ` · note: ${ambiguityNotes.join("; ")}` : ""}`);
  console.log(`   transaction level: ${rowMisses.length ? rowMisses.slice(0, 6).join("; ") : `all ${f.rows.transactions.length} rows match (date, amount, direction, description, currency)`}`);
  console.log(`   after confirmation: ${rec ? `${rec.transactions} txns, in ${rec.moneyInMinor}, out ${rec.moneyOutMinor}, all rows accounted ${rec.everyRowAccountedFor}, amounts match source ${rec.amountsMatchSource}` : `not usable (${fin.ok ? "" : fin.missing.join("; ")})`} · expected ${f.expect.transactions} txns, in ${f.expect.moneyInMinor}, out ${f.expect.moneyOutMinor}`);
  report.push(line);
}
const calls = report.flatMap((r) => (r as { calls: { usage?: { inputTokens?: number; outputTokens?: number } }[] }).calls);
const tin = calls.reduce((s, c) => s + (c.usage?.inputTokens ?? 0), 0);
const tout = calls.reduce((s, c) => s + (c.usage?.outputTokens ?? 0), 0);
console.log(`\n${pass}/${expected.fixtures.length} fixtures fully correct · ${calls.length} model request(s) · ${tin} input + ${tout} output tokens in total`);
if (outPath) writeFileSync(outPath, JSON.stringify({ ranAt: new Date().toISOString(), model: real.model, fixtures: report, totals: { requests: calls.length, inputTokens: tin, outputTokens: tout, pass } }, null, 1));
process.exit(pass === expected.fixtures.length ? 0 : 1);
