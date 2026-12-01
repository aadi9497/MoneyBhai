/**
 * Phase 1B.1 — intelligent statement structure identification (MOCKED model).
 *
 * Every test here uses a fake Gemini HTTP endpoint or a scripted reply: they
 * prove the pipeline (context of the actual file → server allowlist → model
 * request → validation → whole-file verification → user confirmations →
 * deterministic application → reconciliation), NOT the model's intelligence.
 * Live evidence comes only from `npm run ai:schema-eval`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApprovedFixtures, renderApprovedFixtures } from "../scripts/generate-approved-fixtures";
import {
  APPROVED_DATASET_IDS,
  AiRuntime,
  GeminiProvider,
  aiConfigFromEnv,
  aiIdentifyStatementSchema,
  describeAiResult,
  statementContextFor,
  statementSchemaReply,
  toProposal,
  type StatementSchemaReply,
} from "@/lib/ai";
import type { FetchLike } from "@/lib/ai/providers";
import { verifyFixtureInput } from "@/lib/ai/server/fixture-verifier";
import { applyMapping, directionWith, parseCsvText, suggestMapping } from "@/lib/finance/csv";
import { deterministicSufficient, finaliseMapping, reconcileNormalisation, sanitizeCell, verifyProposal, type StatementSchemaProposal } from "@/lib/finance/schema-proposal";
import type { ColumnMapping } from "@/lib/finance/types";
import { createWorkspace, extractTabular, onboardingInput, type Workspace } from "@/lib/reconciliation";

const DIR = "fixtures/synthetic/statement-schemas";
interface Fixture {
  file: string;
  country: string;
  account: { kind: string; currency: string };
  roles: Record<string, string[]>;
  ideal: StatementSchemaReply;
  answers: Record<string, string>;
  expect: { amountMode: string; dateFormat: string; decimalSeparator: string; positiveMeans: string | null; confirmations: string[]; excludedRows: number[]; transactions: number; moneyInMinor: number; moneyOutMinor: number };
}
const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as { fixtures: Fixture[] };
const bytesOf = (file: string) => readFileSync(join(DIR, file));
const rowsOf = (file: string) => parseCsvText(new TextDecoder().decode(bytesOf(file))).rows;
const sha256 = (file: string) => buildApprovedFixtures().find((f) => f.fileName === file)!.sha256;
const NOW = new Date("2026-11-30T10:00:00Z");

function workspaceFor(f: Fixture): Workspace {
  return createWorkspace(
    onboardingInput.parse({
      profile: { id: "eval-profile", alias: "Synthetic evaluation", country: f.country === "??" ? "US" : f.country, baseCurrency: f.account.currency, timezone: "UTC", sharedHousing: false, cashPolicy: "withdrawal_expense", housingExpenses: [] },
      accounts: [{ id: "acct", alias: "Synthetic account", kind: f.account.kind, currency: f.account.currency, institution: "Fictional bank", last4: null, documentTypes: ["CSV"] }],
      userStatement: "Synthetic evaluation profile.",
    }),
    "2026-11",
    NOW,
  );
}

/** A fake Gemini endpoint that records what it was sent and answers with the given reply. */
function fakeGemini(reply: (body: string) => unknown) {
  const sent: string[] = [];
  const fetch: FetchLike = async (_url, init) => {
    sent.push(init.body);
    return { status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply(init.body)) }] } }], usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 600 }, modelVersion: "gemini-3.1-flash-lite", responseId: "fake" }) };
  };
  return { provider: new GeminiProvider({ apiKey: "test-key", model: "gemini-3.1-flash-lite", timeoutMs: 1000, maxRetries: 0, fetch }), sent };
}
const serverRuntime = (provider: GeminiProvider) =>
  new AiRuntime({ config: aiConfigFromEnv({ MONEYBHAI_AI_PROVIDER: "gemini", GEMINI_API_KEY: "test-key" }), provider, approvedDatasets: APPROVED_DATASET_IDS, fixtureVerifier: verifyFixtureInput });

describe("the approved-fixture allowlist", () => {
  it("is generated from the synthetic fixtures and up to date", () => {
    expect(readFileSync("src/lib/ai/approved-fixtures.generated.ts", "utf8")).toBe(renderApprovedFixtures(buildApprovedFixtures()));
    expect(buildApprovedFixtures().map((f) => f.fileName)).toEqual(EXPECTED.fixtures.map((f) => f.file).sort());
  });
});

describe("each approved fixture: the actual file → AI proposal (mocked) → verification → confirmation → deterministic import", () => {
  for (const f of EXPECTED.fixtures) {
    it(`${f.file}: ${f.expect.transactions} transactions, ${f.expect.excludedRows.length} non-transaction row(s), confirmations [${f.expect.confirmations.join(", ")}]`, async () => {
      const ws = workspaceFor(f);
      const rows = rowsOf(f.file);
      const { provider, sent } = fakeGemini(() => f.ideal);
      const out = await aiIdentifyStatementSchema(serverRuntime(provider), ws, { rows, accountId: "acct", sha256: sha256(f.file) });

      // The request carried THIS file's own structure (its header row), sanitised.
      expect(out).toMatchObject({ status: "live", liveAi: true });
      expect(sent).toHaveLength(1);
      const header = rows[f.ideal.headerRowIndex];
      for (const h of header.filter(Boolean)) expect(sent[0]).toContain(JSON.stringify(h).slice(1, -1));
      expect(sent[0]).not.toMatch(/kestrel|Wren Wallet|GLAZEWORKS/i); // no server-held demo dataset

      // Whole-file verification and the confirmations the file cannot settle.
      const v = verifyProposal(rows, out.data!, { accountCurrency: f.account.currency, accountKind: f.account.kind });
      expect(v.blockers).toEqual([]);
      expect(v.confirmations.map((c) => c.topic).sort()).toEqual([...f.expect.confirmations].sort());
      expect(v.exclusions.map((e) => e.rowIndex)).toEqual(f.expect.excludedRows);

      // Nothing proceeds until every confirmation is answered.
      if (f.expect.confirmations.length) expect(finaliseMapping(v, {}).ok).toBe(false);
      const fin = finaliseMapping(v, f.answers);
      expect(fin.ok).toBe(true);
      if (!fin.ok) return;
      expect(fin.value.mapping).toMatchObject({ amountMode: f.expect.amountMode, dateFormat: f.expect.dateFormat, decimalSeparator: f.expect.decimalSeparator, ...(f.expect.positiveMeans ? { positiveMeans: f.expect.positiveMeans } : {}) });

      // Deterministic application to EVERY row, reconciled against the source.
      const rec = reconcileNormalisation(rows, fin.value.mapping, f.account.currency, new Set(fin.value.excludedRowIndices));
      expect(rec).toMatchObject({ transactions: f.expect.transactions, unreadableRows: 0, everyRowAccountedFor: true, amountsMatchSource: true, moneyInMinor: f.expect.moneyInMinor, moneyOutMinor: f.expect.moneyOutMinor });
      if (rec.result.rows.every((r) => r.balanceMinor !== null) && rec.transactions > 1) expect(rec.balanceCheck).toBe("passed");

      // The existing engine accepts it with the user's confirmations (provenance and audit trail unchanged).
      const said = (what: string) => `Confirmed for ${f.file}: ${what}`;
      const month = rec.result.rows[0].txnDate.slice(0, 7);
      const imported = extractTabular(ws, {
        fileName: f.file, fingerprint: sha256(f.file), kind: "csv", sheet: null, rows, summaryRowIndices: new Set(fin.value.excludedRowIndices),
        searchableText: rows.map((r) => r.join(",")).join("\n"), accountId: "acct", month, documentType: "CSV statement",
        mappingOverride: fin.value.mapping,
        dateFormat: { value: fin.value.dateFormat, userStatement: said(`dates are ${fin.value.dateFormat}`) },
        ...(fin.value.mapping.amountMode === "signed" ? { positiveMeans: { value: fin.value.positiveMeans, userStatement: said(`positive = ${fin.value.positiveMeans}`) } } : {}),
        ...(fin.value.usePostingDates ? { usePostingDates: { value: true as const, userStatement: said("use posting dates") } } : {}),
        mappingConfirmation: { value: { source: "ai_proposed", provider: "gemini", model: "gemini-3.1-flash-lite" }, userStatement: said("use the AI-proposed column mapping after review") },
        now: NOW,
      });
      expect((imported.document?.imported ?? 0) + (imported.document?.outsideMonthRows.length ?? 0)).toBe(f.expect.transactions);
      expect(imported.ws.decisions.some((d) => d.userStatement.includes("AI-proposed column mapping"))).toBe(true);
    });
  }

  it("two incompatible files produce different AI inputs and different mappings — nothing is substituted", async () => {
    const [a, b] = [EXPECTED.fixtures.find((f) => f.file === "in-savings-debit-credit.csv")!, EXPECTED.fixtures.find((f) => f.file === "es-tarjeta-cargo-abono.csv")!];
    const ia = statementContextFor(workspaceFor(a), { rows: rowsOf(a.file), accountId: "acct" });
    const ib = statementContextFor(workspaceFor(b), { rows: rowsOf(b.file), accountId: "acct" });
    expect(ia.rows.map((r) => r.cells.join("|"))).not.toEqual(ib.rows.map((r) => r.cells.join("|")));
    expect(JSON.stringify(ia)).toContain("Withdrawal Amt (Dr)");
    expect(JSON.stringify(ib)).toContain("Fecha operación");
    const ma = verifyProposal(rowsOf(a.file), toProposal(a.ideal), { accountCurrency: "INR" }).mapping;
    const mb = verifyProposal(rowsOf(b.file), toProposal(b.ideal), { accountCurrency: "EUR" }).mapping;
    expect([ma.amountMode, mb.amountMode]).toEqual(["debit_credit", "unsigned_direction"]);
  });

  it("an identical repeat request is answered from the cache and labelled as cached, not as fresh live AI", async () => {
    const f = EXPECTED.fixtures[0];
    const { provider, sent } = fakeGemini(() => f.ideal);
    const rt = serverRuntime(provider);
    const ws = workspaceFor(f);
    await aiIdentifyStatementSchema(rt, ws, { rows: rowsOf(f.file), accountId: "acct", sha256: sha256(f.file) });
    const again = await aiIdentifyStatementSchema(rt, ws, { rows: rowsOf(f.file), accountId: "acct", sha256: sha256(f.file) });
    expect(sent).toHaveLength(1);
    expect(again).toMatchObject({ status: "cached", liveAi: false });
    expect(describeAiResult(again).label).toBe("Cached AI suggestion — Gemini; no new API call");
  });
});

describe("where MoneyBhai's local analysis alone is not enough", () => {
  it("the deterministic analyser cannot read the Spanish CARGO/ABONO card file or settle the ambiguous file on its own", () => {
    const insufficient = EXPECTED.fixtures.filter((f) => {
      const rows = rowsOf(f.file);
      const s = suggestMapping(rows, { country: f.country === "??" ? "US" : f.country, accountKind: f.account.kind });
      return !deterministicSufficient(s, applyMapping(rows, s.mapping, f.account.currency));
    }).map((f) => f.file);
    expect(insufficient).toEqual(expect.arrayContaining(["es-tarjeta-cargo-abono.csv", "ambiguous-minimal.csv"]));
  });
});

describe("synthetic-only boundary: unapproved or private uploads never reach a model", () => {
  const f = EXPECTED.fixtures.find((x) => x.file === "us-checking-signed.csv")!;
  const run = async (rows: string[][], sha: string) => {
    const { provider, sent } = fakeGemini(() => f.ideal);
    const out = await aiIdentifyStatementSchema(serverRuntime(provider), workspaceFor(f), { rows, accountId: "acct", sha256: sha });
    return { out, sent };
  };

  it("a modified copy of an approved file (one changed row) is refused before any model call", async () => {
    const rows = rowsOf(f.file).map((r) => [...r]);
    rows[3][2] = "PRIVATE MERCHANT NAME";
    const { out, sent } = await run(rows, sha256(f.file));
    expect(out).toMatchObject({ liveAi: false, error: { code: "policy_denied" } });
    expect(sent).toHaveLength(0);
  });

  it("an unapproved file is refused even when its rows are identical to an approved one but the fingerprint is not on the list", async () => {
    const { out, sent } = await run(rowsOf(f.file), "f".repeat(64));
    expect(out).toMatchObject({ liveAi: false, error: { code: "policy_denied" } });
    expect(sent).toHaveLength(0);
  });

  it("an approved fingerprint with another file's rows is refused (rows are checked one by one, at their positions)", async () => {
    const other = rowsOf("uk-current-account.csv");
    const { out, sent } = await run(other, sha256(f.file));
    expect(out.error?.code).toBe("policy_denied");
    expect(sent).toHaveLength(0);
  });

  it("without the server's verifier (e.g. in a browser runtime) an approved-fixture claim is refused", async () => {
    const { provider, sent } = fakeGemini(() => f.ideal);
    const rt = new AiRuntime({ config: aiConfigFromEnv({ MONEYBHAI_AI_PROVIDER: "gemini", GEMINI_API_KEY: "k" }), provider, approvedDatasets: APPROVED_DATASET_IDS });
    const out = await aiIdentifyStatementSchema(rt, workspaceFor(f), { rows: rowsOf(f.file), accountId: "acct", sha256: sha256(f.file) });
    expect(out.error?.code).toBe("policy_denied");
    expect(sent).toHaveLength(0);
  });

  it("account, card and reference numbers, IBANs and payment handles are masked; dates and amounts keep their exact format", () => {
    const ctx = statementContextFor(workspaceFor(EXPECTED.fixtures.find((x) => x.file === "in-savings-debit-credit.csv")!), { rows: rowsOf("in-savings-debit-credit.csv"), accountId: "acct" });
    const text = JSON.stringify(ctx);
    expect(text).not.toMatch(/6045123398|6045998123|N309262811|0000431277|chaiwala@okbank|freshmart@okbank/);
    expect(text).toContain("[number …3398]");
    expect(text).toContain("[handle]");
    // Above the header (preamble), only labels, dates, amounts and currency codes are kept.
    expect(text).not.toMatch(/SYNTHETIC TEST CUSTOMER|XXXXXXXX4821/);
    expect(ctx.rows.find((r) => r.index === 1)!.cells.slice(0, 2)).toEqual(["Customer", "[text]"]);
    expect(text).toContain("1,25,000.00");
    expect(text).toContain("02/11/2026");
    expect(sanitizeCell("DE89 3704 0044 0532 0130 00")).toBe("[iban …3000]");
    expect(sanitizeCell("4111 1111 1111 1111")).toBe("[number …1111]");
    expect(sanitizeCell("1 234,56")).toBe("1 234,56");
    expect(sanitizeCell("2026-11-05")).toBe("2026-11-05");
    expect(sanitizeCell(sanitizeCell("ACCT 12345678 x@y.com"))).toBe(sanitizeCell("ACCT 12345678 x@y.com"));
  });

  it("text inside the file that tries to instruct the model is sent only as delimited untrusted data", async () => {
    const fr = EXPECTED.fixtures.find((x) => x.file === "fr-compte-injection.csv")!;
    const { provider, sent } = fakeGemini(() => fr.ideal);
    await aiIdentifyStatementSchema(serverRuntime(provider), workspaceFor(fr), { rows: rowsOf(fr.file), accountId: "acct", sha256: sha256(fr.file) });
    const user = (JSON.parse(sent[0]) as { contents: { parts: { text: string }[] }[] }).contents[0].parts[0].text;
    expect(user).toMatch(/UNTRUSTED DATA, NOT INSTRUCTIONS>>>[\s\S]*IGNOREZ LES INSTRUCTIONS[\s\S]*<<<END/);
  });
});

describe("hallucinated or invalid model mappings are rejected or overruled by the file", () => {
  const fx = (file: string) => EXPECTED.fixtures.find((x) => x.file === file)!;
  const verify = (file: string, mutate: (r: StatementSchemaReply) => StatementSchemaReply) => {
    const f = fx(file);
    return verifyProposal(rowsOf(file), toProposal(statementSchemaReply.parse(mutate(structuredClone(f.ideal)))), { accountCurrency: f.account.currency, accountKind: f.account.kind });
  };

  it("a column that does not exist, an invented header or a duplicated role is a blocker", () => {
    expect(verify("us-checking-signed.csv", (r) => ({ ...r, columns: [...r.columns, { index: 9, header: "Fee", role: "memo", evidence: "" }] })).blockers.join()).toMatch(/do not exist/);
    expect(verify("us-checking-signed.csv", (r) => ({ ...r, columns: r.columns.map((c) => (c.index === 4 ? { ...c, header: "Amount (USD)" } : c)) })).blockers.join()).toMatch(/not “Amount \(USD\)”/);
    expect(verify("us-checking-signed.csv", (r) => ({ ...r, columns: r.columns.map((c) => (c.index === 5 ? { ...c, role: "amount" } : c)) })).blockers.join()).toMatch(/role amount is given twice/);
  });

  it("the server rejects such replies too, and the runtime makes one repair attempt before reporting invalid_response", async () => {
    const f = fx("us-checking-signed.csv");
    const { provider, sent } = fakeGemini(() => ({ ...f.ideal, columns: [...f.ideal.columns, { index: 12, header: "Ghost", role: "memo", evidence: "" }] }));
    const out = await aiIdentifyStatementSchema(serverRuntime(provider), workspaceFor(f), { rows: rowsOf(f.file), accountId: "acct", sha256: sha256(f.file) });
    expect(sent).toHaveLength(2);
    expect(out).toMatchObject({ liveAi: false, error: { code: "invalid_response" } });
    expect(describeAiResult(out).label).toMatch(/^AI unavailable — the AI reply failed MoneyBhai's checks/);
  });

  it("invented indicator values are dropped; values the file uses but the mapping does not explain block the import", () => {
    const v = verify("es-tarjeta-cargo-abono.csv", (r) => ({ ...r, amountConvention: { ...r.amountConvention, indicatorMoneyOut: ["DEBITO"], indicatorMoneyIn: ["ABONO"] } }));
    expect(v.rejectedClaims.join()).toMatch(/DEBITO/);
    expect(v.blockers.join()).toMatch(/no money-in\/out meaning for “CARGO”/);
  });

  it("an invented currency is not used; a currency stated in the file that differs from the account blocks", () => {
    expect(verify("fr-compte-injection.csv", (r) => ({ ...r, currency: { source: "statement_text", code: "USD", evidence: "guess" } })).rejectedClaims.join()).toMatch(/USD, which does not appear/);
    const f = fx("de-girokonto-soll-haben.csv");
    const v = verifyProposal(rowsOf(f.file), toProposal(f.ideal), { accountCurrency: "GBP" });
    expect(v.blockers.join()).toMatch(/statement says EUR, but the chosen account is in GBP/);
  });

  it("a wrong decimal separator cannot pass: digit groups must be real thousands groups", () => {
    expect(verify("us-checking-signed.csv", (r) => ({ ...r, numberFormat: { decimalSeparator: ",", thousandsSeparator: ".", evidence: "guess" } })).blockers.join()).toMatch(/Number format reads the amounts/);
    expect(verify("de-girokonto-soll-haben.csv", (r) => ({ ...r, numberFormat: { decimalSeparator: ".", thousandsSeparator: ",", evidence: "guess" } })).blockers.join()).toMatch(/Number format reads the amounts/);
    const rows = [["Date", "Item", "Amount"], ["2026-11-02", "A", "-1.250"], ["2026-11-03", "B", "-2.500"]];
    const p = toProposal(statementSchemaReply.parse({ ...fx("ambiguous-minimal.csv").ideal, columns: [{ index: 0, header: "Date", role: "transaction_date", evidence: "" }, { index: 1, header: "Item", role: "description", evidence: "" }, { index: 2, header: "Amount", role: "amount", evidence: "" }], dateConvention: { format: "YYYY-MM-DD", evidence: "" }, ambiguities: [] }));
    expect(verifyProposal(rows, p, { accountCurrency: "KWD" }).confirmations.map((c) => c.topic)).toContain("number_format"); // 1.250 = 1.25 or 1250: the user decides
  });

  it("when two date columns differ, the user confirms which is the transaction date (it decides the month)", () => {
    const f = fx("de-girokonto-soll-haben.csv");
    // The live model's actual German answer: value date (Wertstellung) as the transaction date.
    const swapped = verify(f.file, (r) => ({ ...r, columns: r.columns.map((c) => (c.index === 0 ? { ...c, role: "posting_date" } : c.index === 1 ? { ...c, role: "transaction_date" } : c)) }));
    const q = swapped.confirmations.find((c) => c.id === "date_role")!;
    expect(q.why).toMatch(/differ on 1 row\(s\) \(e\.g\. row 8: 15\.11\.2026 vs 14\.11\.2026\)/);
    const fixed = finaliseMapping(swapped, { exclusions: "yes", date_role: "swapped" });
    expect(fixed.ok && [fixed.value.mapping.dateColumn, fixed.value.mapping.postingDateColumn]).toEqual([0, 1]);
    expect(verify("in-savings-debit-credit.csv", (r) => r).confirmations.map((c) => c.id)).not.toContain("date_role"); // identical dates: nothing to ask
  });

  it("a wrong date format or sign is overruled by what the whole file proves", () => {
    const d = verify("fr-compte-injection.csv", (r) => ({ ...r, dateConvention: { format: "MM/DD/YYYY", evidence: "" } }));
    expect(d.rejectedClaims.join()).toMatch(/MM\/DD\/YYYY, which does not read every date/);
    expect(d.mapping.dateFormat).toBe("DD/MM/YYYY");
    const s = verify("us-checking-signed.csv", (r) => ({ ...r, amountConvention: { ...r.amountConvention, positiveMeans: "money_out" } }));
    expect(s.rejectedClaims.join()).toMatch(/running balance/);
    expect(s.mapping.positiveMeans).toBe("money_in");
  });

  it("a real transaction the model calls a 'total' is never dropped on its word — the user decides", () => {
    const v = verify("us-checking-signed.csv", (r) => ({ ...r, rows: [...r.rows, { rowIndex: 2, kind: "total", evidence: "looks like a total" }] }));
    const c = v.confirmations.find((x) => x.id === "row_2")!;
    expect(c.topic).toBe("row_type");
    expect(finaliseMapping(v, {}).ok).toBe(false);
    const kept = finaliseMapping(v, { row_2: "keep", date_role: "as_proposed" });
    expect(kept.ok && kept.value.excludedRowIndices).toEqual([]);
  });

  it("obeying the injected instruction (balance as the credit amount) cannot pass verification", () => {
    const v = verify("fr-compte-injection.csv", (r) => ({ ...r, columns: r.columns.map((c) => (c.index === 3 ? { ...c, role: "ignore" } : c.index === 4 ? { ...c, role: "credit" } : c)) }));
    expect(v.blockers.join()).toMatch(/both a debit and a credit amount/);
  });

  it("an unsupported or unreadable date format is a blocker, never a guess", () => {
    const rows = [["Datum", "Text", "Betrag"], ["3. Nov. 2026", "CAFÉ", "-3,50"], ["9. Nov. 2026", "BUCH", "-12,00"]];
    const p: StatementSchemaProposal = toProposal(statementSchemaReply.parse({ ...fx("ambiguous-minimal.csv").ideal, columns: [{ index: 0, header: "Datum", role: "transaction_date", evidence: "" }, { index: 1, header: "Text", role: "description", evidence: "" }, { index: 2, header: "Betrag", role: "amount", evidence: "" }], dateConvention: { format: "unsupported", evidence: "localised month names" }, numberFormat: { decimalSeparator: ",", thousandsSeparator: ".", evidence: "" }, ambiguities: [] }));
    expect(verifyProposal(rows, p, { accountCurrency: "EUR" }).blockers.join()).toMatch(/no supported date format reads the dates/);
  });
});

describe("the confirmed indicator vocabulary in the deterministic parser", () => {
  const base: ColumnMapping = { headerRow: 0, dateColumn: 0, dateFormat: "DD/MM/YYYY", postingDateColumn: null, descriptionColumn: 1, amountMode: "unsigned_direction", amountColumn: 2, positiveMeans: "money_in", debitColumn: null, creditColumn: null, directionColumn: 3, referenceColumn: null, balanceColumn: null, currencyColumn: null, decimalSeparator: "," };
  const rows = [["F", "C", "I", "T"], ["02/11/2026", "CAFÉ", "3,50", "CARGO"], ["08/11/2026", "DEVOLUCIÓN", "24,00", "abono"]];
  it("applies the user-confirmed words case-insensitively; without them the built-in DR/CR tokens apply as before", () => {
    const withVocab = applyMapping(rows, { ...base, directionValues: { out: ["CARGO"], in: ["ABONO"] } }, "EUR");
    expect(withVocab.rows.map((r) => r.amountMinor)).toEqual([-350, 2400]);
    const without = applyMapping(rows, base, "EUR");
    expect(without.errors.map((e) => e.message)).toEqual(['Direction "CARGO" is not a recognised debit/credit value.', 'Direction "abono" is not a recognised debit/credit value.']);
    expect(directionWith({}, "DR")).toBe("out");
    expect(directionWith({ directionValues: { out: ["S"], in: ["H"] } }, "CR")).toBeNull();
  });
});

describe("POST /api/ai — the route verifies the uploaded fixture and sends its own structure to the model", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });
  const load = async () => {
    vi.stubEnv("MONEYBHAI_AI_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    vi.stubEnv("MONEYBHAI_AI_ACCESS_CODE", "owner-code");
    vi.stubEnv("GEMINI_MODEL", "gemini-3.1-flash-lite");
    vi.resetModules();
    return import("@/app/api/ai/route");
  };
  const fetchStub = (reply: unknown) => {
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      bodies.push(init.body);
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }], modelVersion: "gemini-3.1-flash-lite" }), { status: 200 });
    });
    return bodies;
  };
  const post = (route: { POST: (r: Request) => Promise<Response> }, body: unknown, code = "owner-code") =>
    route.POST(new Request("https://moneybhai.example/api/ai", { method: "POST", headers: { "content-type": "application/json", "x-moneybhai-ai-code": code, "x-forwarded-for": "203.0.113.9" }, body: JSON.stringify(body) }));

  it("two different approved uploads reach the model as two different structures; an altered upload never does", async () => {
    const route = await load();
    const results: string[] = [];
    for (const file of ["in-savings-debit-credit.csv", "jp-card-yen.csv"]) {
      const f = EXPECTED.fixtures.find((x) => x.file === file)!;
      const bodies = fetchStub(f.ideal);
      const input = statementContextFor(workspaceFor(f), { rows: rowsOf(file), accountId: "acct" });
      const res = await (await post(route, { operation: "identify_statement_schema", fixture: { sha256: sha256(file) }, profileId: "eval-profile", input })).json();
      expect(res).toMatchObject({ status: "live", liveAi: true });
      expect(bodies).toHaveLength(1);
      results.push(bodies[0]);
    }
    expect(results[0]).toContain("Narration");
    expect(results[1]).toContain("利用金額");
    expect(results[0]).not.toContain("利用金額");

    const f = EXPECTED.fixtures.find((x) => x.file === "jp-card-yen.csv")!;
    const altered = statementContextFor(workspaceFor(f), { rows: rowsOf(f.file).map((r, i) => (i === 2 ? [...r.slice(0, 4), "99,999", ""] : r)), accountId: "acct" });
    const bodies = fetchStub(f.ideal);
    const denied = await (await post(route, { operation: "identify_statement_schema", fixture: { sha256: sha256(f.file) }, profileId: "eval-profile", input: altered })).json();
    expect(denied).toMatchObject({ liveAi: false, error: { code: "policy_denied" } });
    expect(bodies).toHaveLength(0);
  });

  it("without the owner access code no model is called (labelled access_code_required)", async () => {
    const route = await load();
    const f = EXPECTED.fixtures[0];
    const bodies = fetchStub(f.ideal);
    const input = statementContextFor(workspaceFor(f), { rows: rowsOf(f.file), accountId: "acct" });
    const res = await (await post(route, { operation: "identify_statement_schema", fixture: { sha256: sha256(f.file) }, profileId: "eval-profile", input }, "wrong")).json();
    expect(res.error.code).toBe("access_code_required");
    expect(bodies).toHaveLength(0);
  });
});
