/**
 * moneybhai-financial-reconciliation skill: document intelligence, gates,
 * accounting, approval and official outputs, verified against the synthetic
 * fixtures and hand-computed totals in fixtures/reconciliation-skill/.
 */
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildMonthView } from "@/lib/finance/reconcile";
import { parseCsvText } from "@/lib/finance/csv";
import { sheetRows } from "@/lib/finance/workbook";
import { readWorkbook } from "@/lib/files/xlsx";
import {
  FIXED_SHEETS,
  FORBIDDEN_SHEETS,
  MASTER_DATA_COLUMNS,
  monthSheetName,
  SkillError,
  analyseTabular,
  applyCategoryOp,
  applyDecisions,
  approveMonthFromPreview,
  buildConsolidatedWorkbook,
  buildOfficialModel,
  buildOutputs,
  buildPreview,
  createWorkspace,
  decisionInput,
  extractTabular,
  gateStatus,
  generatedQuestions,
  interpretedDocument,
  isExplicitApproval,
  onboardingInput,
  recordPreview,
  renderPreviewMarkdown,
  reopenMonthWithReason,
  restoreMoneyBhaiWorkbook,
  savingsRateBasisPoints,
  updateInventory,
  validateConsolidatedWorkbook,
  validateInterpretedRows,
  type InterpretedDocument,
  type Workspace,
} from "@/lib/reconciliation";
import { NOW, csvDoc, expected, json, minor, pdfDoc, runScenario, textDoc, xlsxDoc } from "./skill-helpers";

const SEP = expected["2026-09"] as Record<string, unknown> & { categories: Record<string, string>; subcategories: Record<string, string> };
const decide = (ws: Workspace, ...raw: unknown[]) => applyDecisions(ws, raw.map((r) => decisionInput.parse(r)), NOW).ws;
const approveNow = (ws: Workspace, statement = "Yes, I approve the September preview as final.") => {
  const p = buildPreview(ws, "2026-09", NOW);
  const shown = recordPreview(ws, p);
  return approveMonthFromPreview(shown, "2026-09", { previewHash: p.hash, userStatement: statement, now: NOW });
};

describe("document intelligence", () => {
  it("reads the unfamiliar bank CSV from headers and values, with no questions left", async () => {
    const doc = await csvDoc("lotus-bank-savings-2026-09.csv");
    const a = analyseTabular(doc.rows, { country: "IN", accountKind: "bank", currency: "INR" });
    expect(a.suggestion.mapping.amountMode).toBe("debit_credit");
    expect(a.suggestion.mapping.dateFormat).toBe("DD/MM/YYYY");
    expect(a.columns.map((c) => c.role)).toEqual(["Transaction date", "Posting date", "Description", "Reference", "Debit (money out)", "Credit (money in)", "Running balance"]);
    expect(a.questions).toEqual([]);
    expect(a.rowCount).toBe(15);
  });

  it("reads the card XLSX: metadata rows, Excel dates, unsigned amounts with a Dr/Cr column, total row skipped", async () => {
    const doc = await xlsxDoc("orbit-credit-card-2026-09.xlsx");
    const s = doc.sheets[0];
    const a = analyseTabular(s.rows, { country: "IN", accountKind: "credit_card", currency: "INR", summaryRowIndices: s.summaryRowIndices });
    expect(a.suggestion.mapping.amountMode).toBe("unsigned_direction");
    expect(a.rowCount).toBe(13);
    expect(a.preview.find((r) => r.description === "PAYMENT RECEIVED - THANK YOU")!.amountMinor).toBe(minor("42310.00"));
    expect(a.preview.find((r) => r.description === "SPICE ROUTE RESTAURANT")!.amountMinor).toBe(-minor("4200.00"));
  });

  it("extracts the text-based PDF into numbered lines", async () => {
    const pdf = await pdfDoc("wanderlust-travel-card-2026-09.pdf");
    expect(pdf.pages).toHaveLength(1);
    expect(pdf.pages[0].lines).toHaveLength(14);
    expect(pdf.pages[0].lines[5].text).toBe("18 Sep 2026  CARD LOAD FROM LOTUS BANK  480.00 CR");
    expect(textDoc("notes-september-2026.txt").pages[0].lines[1].text).toContain("my share is 300.00");
  });

  describe("interpreted rows are validated against the document, never trusted", async () => {
    const pdf = await pdfDoc("wanderlust-travel-card-2026-09.pdf");
    const base = interpretedDocument.parse(json("scenario/interpretation-wanderlust-2026-09.json"));
    const variant = (patch: (d: InterpretedDocument) => void) => {
      const d = structuredClone(base);
      patch(d);
      return validateInterpretedRows(pdf.pages, d, "USD").errors;
    };

    it("accepts the recorded interpretation and reconciles the stated totals", () => {
      const v = validateInterpretedRows(pdf.pages, base, "USD");
      expect(v.errors).toEqual([]);
      expect(v.rows.map((r) => r.amountMinor)).toEqual([48000, -21000, -1250, -3840, -9500]);
      expect(v.statementTotals.every((t) => t.ok)).toBe(true);
      expect(v.period).toMatchObject({ start: "2026-09-01", end: "2026-09-30" });
    });
    it("rejects an invented amount", () => expect(variant((d) => (d.rows[1].amountText = "201.00 DR")).join()).toMatch(/not on the line/));
    it("rejects an invented transaction citing a non-transaction line", () => expect(variant((d) => d.rows.push({ ...d.rows[1], line: 14 })).join()).toMatch(/not on the line/));
    it("rejects a direction that contradicts the DR/CR marker", () => expect(variant((d) => (d.rows[2].direction = "money_in")).join()).toMatch(/marks this as money out/));
    it("rejects an omitted transaction line", () => expect(variant((d) => d.rows.pop()).join()).toMatch(/line 10 looks like a transaction/));
    it("rejects rows that do not reconcile with the stated totals", () =>
      expect(variant((d) => {
        d.rows.pop();
        d.ignoredLines.push({ page: 1, line: 10, reason: "skipped" });
      }).join()).toMatch(/Stated total money out/));
    it("rejects a currency that differs from the account", () => expect(validateInterpretedRows(pdf.pages, base, "INR").errors.join()).toMatch(/rates are never invented/));
  });

  it("never guesses an ambiguous date format: it asks, then uses the user's confirmed answer", () => {
    let ws = createWorkspace(onboardingInput.parse(json("scenario/onboarding.json")), "2026-09", NOW);
    const text = "Date,Details,Amount,Balance\n05/09/2026,CAFE ONE,-10.00,90.00\n07/09/2026,CAFE TWO,-20.00,70.00\n";
    const input = { fileName: "ambiguous.csv", fingerprint: "a".repeat(64), kind: "csv" as const, sheet: null, rows: parseCsvText(text).rows, searchableText: text, accountId: "lotus-savings", month: "2026-09", documentType: "bank statement", country: "US", now: NOW };
    expect(() => extractTabular(ws, input)).toThrow(/Ambiguous date format/);
    expect(() => extractTabular(ws, input)).toThrow(/Unproven sign convention/);
    ws = extractTabular(ws, { ...input, dateFormat: { value: "DD/MM/YYYY", userStatement: "Dates are day first." }, positiveMeans: { value: "money_in", userStatement: "Minus means money out." } }).ws;
    expect(ws.engine.transactions.map((t) => t.txnDate)).toEqual(["2026-09-05", "2026-09-07"]);
    expect(ws.decisions.at(-1)?.kind).toBe("extraction_confirmation");
  });
});

describe("full September scenario", async () => {
  const extracted = await runScenario("extracted");
  const decided = await runScenario("decided");

  it("imports every document once, dedupes the overlapping download and keeps out-of-month rows as evidence", () => {
    const docs = Object.fromEntries(extracted.documents.map((d) => [d.fileName, d]));
    expect(docs["lotus-bank-savings-2026-09.csv"]).toMatchObject({ imported: 15, balanceCheck: "passed", periodSource: "statement_declared" });
    expect(docs["lotus-bank-savings-2026-09-15-to-30.csv"]).toMatchObject({ imported: 0, skippedDuplicate: 9 });
    expect(docs["orbit-credit-card-2026-09.xlsx"]).toMatchObject({ imported: 12, outsideMonthRows: [expect.objectContaining({ description: "CINEPLEX MOVIES", txnDate: "2026-08-31" })] });
    expect(docs["wanderlust-travel-card-2026-09.pdf"]).toMatchObject({ imported: 5, extractionMethod: "llm_interpreted_evidence_validated" });
    expect(Object.values(extracted.months["2026-09"].inventory).map((i) => i.status)).toEqual(["complete", "complete", "complete", "not_required"]);
    const pdfTxn = extracted.engine.transactions.find((t) => t.description === "HARBOURVIEW HOTEL")!;
    expect(pdfTxn).toMatchObject({ origin: "pdf", sourceRef: "page 1, line 7", currency: "USD", amountMinor: -21000 });
  });

  it("blocks approval until the source and clarification gates are satisfied", async () => {
    const g = gateStatus(extracted, "2026-09");
    expect(g.sources.problems.join()).toMatch(/has not yet confirmed/);
    expect(g.clarifications.unanswered).toHaveLength(6);
    expect(g.clarifications.generated.map((q) => q.kind).sort()).toEqual(["classify", "classify", "classify", "classify", "classify", "duplicate", "fx_rate", "fx_rate", "fx_rate", "housing_share", "housing_share"]);
    const p = buildPreview(extracted, "2026-09", NOW);
    expect(p.readyForApproval).toBe(false);
    expect(() => approveMonthFromPreview(recordPreview(extracted, p), "2026-09", { previewHash: p.hash, userStatement: "Yes, approve", now: NOW })).toThrow(/not ready/);
  });

  it("raises low-confidence and interpretation-conflict questions for provisional LLM readings", async () => {
    const suggested = await runScenario("suggested");
    const kinds = generatedQuestions(suggested, "2026-09").map((q) => q.id.split(":")[0]);
    expect(kinds).toContain("low");
    expect(kinds).toContain("conflict");
  });

  it("computes the hand-calculated totals exactly", () => {
    const p = buildPreview(decided, "2026-09", NOW);
    expect(p.gates.ready).toBe(true);
    expect(p.validation.filter((v) => !v.ok)).toEqual([]);
    expect(p.readyForApproval).toBe(true);
    expect(p.totals).toMatchObject({
      transactionCount: SEP.transactions,
      incomeMinor: minor(SEP.income as string),
      expensesMinor: minor(SEP.expenses as string),
      netSavingsMinor: minor(SEP.netSavings as string),
      savingsRatePercent: SEP.savingsRatePercent,
      investmentsMinor: minor(SEP.investments as string),
      otherReceivedMinor: minor(SEP.otherReceived as string),
      otherSentMinor: minor(SEP.otherSent as string),
      rewardsMinor: minor(SEP.rewards as string),
    });
    // Unused active categories are listed at zero; compare the categories with spending.
    expect(Object.fromEntries(p.categoryTotals.filter((c) => p.expensesByCategory.some((x) => x.categoryId === c.categoryId)).map((c) => [c.categoryId, c.totalMinor]))).toEqual(Object.fromEntries(Object.entries(SEP.categories).map(([k, v]) => [k, minor(v)])));
    expect(p.categoryTotals.find((c) => c.categoryId === "miscellaneous")!.subcategories).toEqual([{ categoryId: "healthcare", name: "Healthcare", totalMinor: minor(SEP.subcategories.healthcare) }]);
    expect(savingsRateBasisPoints(p.totals.netSavingsMinor, p.totals.incomeMinor)).toBe(4892);
  });

  it("applies the accounting rules: shares only, refunds negative, no transfers or repayments counted", () => {
    const p = buildPreview(decided, "2026-09", NOW);
    const all = [...p.expensesByCategory.flatMap((c) => c.rows), ...p.income, ...p.otherReceived, ...p.neutral];
    const row = (d: string) => all.find((r) => r.description === d)!;
    expect(row("GREENVIEW RESIDENCY RENT").expenseMinor).toBe(minor("30000.00"));
    expect(row("SPICE ROUTE RESTAURANT")).toMatchObject({ type: "shared_expense", expenseMinor: minor("1400.00"), layer: "user_decision" });
    expect(row("Movie tickets (paid by Priya)").expenseMinor).toBe(minor("300.00"));
    expect(row("URBAN THREADS APPAREL REFUND").expenseMinor).toBe(-minor("1200.00"));
    expect(row("UPI-RAHUL SHARMA-DINNER SPLIT")).toMatchObject({ type: "reimbursement", incomeMinor: 0, expenseMinor: 0, otherReceivedMinor: minor("1400.00") });
    expect(row("UPI-ANANYA RAO-RENT SHARE")).toMatchObject({ type: "money_received", incomeMinor: 0 });
    for (const d of ["CREDIT CARD PAYMENT XX9021", "PAYMENT RECEIVED - THANK YOU", "TRANSFER TO FOREX CARD XX7788", "CARD LOAD FROM LOTUS BANK"]) expect(row(d), d).toMatchObject({ expenseMinor: 0, incomeMinor: 0, otherReceivedMinor: 0, otherSentMinor: 0 });
    expect(row("HARBOURVIEW HOTEL")).toMatchObject({ originalCurrency: "USD", expenseMinor: minor("17500.00") });
    expect(p.expensesByCategory.find((c) => c.categoryId === "food")!.rows.filter((r) => r.description === "MORNING BREW CAFE")).toHaveLength(3);
    expect(p.investments.contributions.map((r) => r.investmentMinor)).toEqual([minor("15000.00")]);
    expect(renderPreviewMarkdown(p)).toContain("ready for your approval");
  });

  it("never turns a one-time correction into a rule; a permanent rule needs explicit confirmation", async () => {
    const ws = await runScenario("onboarded");
    const before = (await runScenario("clarified")).engine.rules.length;
    expect(before).toBe(ws.engine.rules.length);
    expect(decided.engine.rules.length).toBe(before + 1); // only the explicitly confirmed Healthcare rule
    const clarified = await runScenario("clarified");
    expect(() => decide(clarified, { kind: "classify", txnId: "ref:lotus-savings|2026-09-29|PHARMA PLUS CHEMIST", classification: { type: "personal_expense", categoryId: "healthcare" }, scope: "permanent", userStatement: "Healthcare" })).toThrow(/confirmPermanent/);
  });

  describe("approval gate", () => {
    it("treats corrections and hesitant answers as not approval", () => {
      for (const s of ["Change the cafe to Food, but otherwise fine", "Looks good but wait for Priya", "Don't approve yet", "Here is another statement"]) expect(isExplicitApproval(s), s).toBe(false);
      for (const s of ["Yes, I approve the September preview as final.", "Approved.", "Yes", "Confirmed, no changes needed"]) expect(isExplicitApproval(s), s).toBe(true);
      expect(() => approveNow(decided, "Change the cafe to Food, but otherwise fine")).toThrow(/not an explicit/);
    });
    it("refuses a preview that was never shown, or records that changed after it was shown", () => {
      const p = buildPreview(decided, "2026-09", NOW);
      expect(() => approveMonthFromPreview(decided, "2026-09", { previewHash: p.hash, userStatement: "Yes", now: NOW })).toThrow(/No preview has been presented/);
      const shown = recordPreview(decided, p);
      const changed = decide(shown, { kind: "classify", txnId: "ref:orbit-card|2026-09-06|CITYRIDE CABS", classification: { type: "personal_expense", categoryId: "miscellaneous" }, userStatement: "Make the cab Miscellaneous." });
      expect(() => approveMonthFromPreview(changed, "2026-09", { previewHash: p.hash, userStatement: "Yes", now: NOW })).toThrow(/changed after the preview/);
    });
    it("approves the shown preview, snapshots it immutably, and refuses edits afterwards", () => {
      const ws = approveNow(decided);
      expect(ws.engine.closures["2026-09"].versions).toHaveLength(1);
      expect(ws.months["2026-09"].approvals[0]).toMatchObject({ version: 1, userStatement: "Yes, I approve the September preview as final." });
      expect(() => decide(ws, { kind: "classify", txnId: "ref:orbit-card|2026-09-06|CITYRIDE CABS", classification: { type: "personal_expense", categoryId: "miscellaneous" }, userStatement: "x" })).toThrow(/approved and closed/);
      expect(() => approveNow(ws)).toThrow(/already approved/);
    });
  });

  describe("official outputs", async () => {
    const approved = approveNow(decided);
    const model = buildOfficialModel(approved, NOW);
    const outputs = buildOutputs(approved, model);
    const bytes = await buildConsolidatedWorkbook(approved, model);
    const life = expected["lifetime-after-2026-09-v1"] as Record<string, string>;

    it("derives every output from the approved ledger and validates itself", () => {
      expect(model.validation.filter((v) => !v.ok)).toEqual([]);
      expect(model.months.map((m) => m.month)).toEqual(["2026-07", "2026-08", "2026-09"]);
      expect(model.lifetime).toMatchObject({ incomeMinor: minor(life.income), expensesMinor: minor(life.expenses), netSavingsMinor: minor(life.netSavings), investmentsMinor: minor(life.investments) });
      const hist = expected.history as Record<string, Record<string, string | number>>;
      for (const m of ["2026-07", "2026-08"]) expect(model.months.find((x) => x.month === m)!.totals).toMatchObject({ incomeMinor: minor(hist[m].income as string), expensesMinor: minor(hist[m].expenses as string), savingsRatePercent: hist[m].savingsRatePercent });
    });

    it("writes the five JSON records with provenance and the decision layers kept apart", () => {
      expect(Object.keys(outputs)).toEqual(["profile.json", "rulebook.json", "transactions.json", "reconciliation.json", "analytics.json"]);
      const txns = outputs["transactions.json"] as { entries: Record<string, unknown>[] };
      expect(txns.entries).toHaveLength(model.ledger.length);
      expect(txns.entries.find((e) => e.description === "HARBOURVIEW HOTEL")).toMatchObject({ sourceRef: "page 1, line 7", extractionMethod: "llm_interpreted_evidence_validated", userConfirmed: ["base_currency_amount"] });
      expect(txns.entries.find((e) => e.description === "DR MEHTA CLINIC")).toMatchObject({ layer: "llm_interpretation_provisional", categoryId: "healthcare" });
      const rec = outputs["reconciliation.json"] as { months: { month: string; approvals: unknown[]; userDecisions: { userStatement: string }[] }[]; outstanding: Record<string, number> };
      const sep = rec.months.find((m) => m.month === "2026-09")!;
      expect(sep.approvals).toHaveLength(1);
      expect(sep.userDecisions.every((d) => d.userStatement.trim().length > 0)).toBe(true);
      expect(rec.outstanding).toMatchObject({ receivablesMinor: minor(SEP.receivables as string), payablesMinor: minor(SEP.payables as string) });
      const rb = outputs["rulebook.json"] as { naturalLanguageRules: { enforcement: string }[] };
      expect(rb.naturalLanguageRules.map((r) => r.enforcement)).toEqual(["deterministic", "interpreter_guidance"]);
    });

    it("produces the contracted workbook and proves it by re-reading the file", async () => {
      const checks = await validateConsolidatedWorkbook(bytes, model);
      expect(checks.filter((c) => !c.ok)).toEqual([]);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(bytes as unknown as ArrayBuffer);
      const names = wb.worksheets.map((w) => w.name);
      expect(names).toEqual([...FIXED_SHEETS, "Jul 2026", "Aug 2026", "Sep 2026"]);
      for (const f of FORBIDDEN_SHEETS) expect(names).not.toContain(f);
      expect(names.filter((n) => /money owed|bills|obligation|summary|matrix/i.test(n))).toEqual([]);
      // Overview combines the KPIs, the monthly summary/trend and the category matrix.
      const col1: string[] = [];
      wb.getWorksheet("Overview")!.eachRow((row) => col1.push(String(row.getCell(1).value ?? "")));
      for (const label of ["Key figures (all approved months)", "Monthly summary and trend", "Category matrix (personal expenditure by category and month)", "Validation"]) expect(col1, label).toContain(label);
      const matrixStart = col1.indexOf("Category matrix (personal expenditure by category and month)");
      expect(col1.slice(matrixStart + 2, matrixStart + 8)).toEqual(["Food", "Household", "Miscellaneous", "Rent", "Shopping", "Transport"]);
      // Each approved month has its own sheet; Master Data has one row per approved entry.
      for (const m of model.months) expect(wb.getWorksheet(monthSheetName(m.month)), m.month).toBeDefined();
      const md = wb.getWorksheet("Master Data")!;
      expect((md.getRow(1).values as unknown[]).slice(1)).toEqual([...MASTER_DATA_COLUMNS].map((c) => (c === "Amount" ? "Amount (INR)" : c)));
    });

    it("restores the approved months exactly from its own workbook, without overwriting approved months", async () => {
      const fresh = createWorkspace(onboardingInput.parse(json("scenario/onboarding.json")), "2026-10", NOW);
      const grids = await readWorkbook(bytes);
      const restored = restoreMoneyBhaiWorkbook(fresh, { fileName: "MoneyBhai-alex.xlsx", fingerprint: "b".repeat(64), sheets: grids, userStatement: "Restore my workbook.", now: NOW });
      expect(restored.restoredMonths).toEqual(["2026-07", "2026-08", "2026-09"]);
      const again = buildOfficialModel(restored.ws, NOW);
      expect(again.lifetime).toEqual(model.lifetime);
      expect(again.ledger.map((e) => [e.txnId, e.expenseMinor, e.incomeMinor])).toEqual(model.ledger.map((e) => [e.txnId, e.expenseMinor, e.incomeMinor]));
      const twice = restoreMoneyBhaiWorkbook(restored.ws, { fileName: "MoneyBhai-alex.xlsx", fingerprint: "b".repeat(64), sheets: grids, userStatement: "Again", now: NOW });
      expect(twice.restoredMonths).toEqual([]);
      expect(twice.skippedMonths.map((s) => s.month)).toEqual(["2026-07", "2026-08", "2026-09"]);
    });

    it("refuses to restore a workbook whose Master Data was edited", async () => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(bytes as unknown as ArrayBuffer);
      const md = wb.getWorksheet("Master Data")!;
      const header = (md.getRow(1).values as unknown[]).map(String);
      md.getRow(2).getCell(header.indexOf("Expense")).value = 999999;
      const edited = new Uint8Array(await wb.xlsx.writeBuffer());
      const fresh = createWorkspace(onboardingInput.parse(json("scenario/onboarding.json")), "2026-10", NOW);
      const sheets = await readWorkbook(edited);
      expect(() => restoreMoneyBhaiWorkbook(fresh, { fileName: "edited.xlsx", fingerprint: "c".repeat(64), sheets, userStatement: "Restore", now: NOW })).toThrow(/do not match the workbook's Overview/);
    });

    it("revises a reopened month as a new version and keeps the previous approval", () => {
      const v2exp = expected["2026-09-v2-after-reopen"] as Record<string, string | number>;
      let ws = reopenMonthWithReason(approved, "2026-09", "Movie share was 450", "Please reopen September, my movie share was actually 450.", new Date(NOW.getTime() + 1000));
      expect(buildOfficialModel(ws, NOW).months.map((m) => [m.month, m.version, m.revisionInProgress])).toEqual([["2026-07", 1, false], ["2026-08", 1, false], ["2026-09", 1, true]]);
      ws = decide(ws, { kind: "remove_shared_expense", expense: { ref: "movie" }, userStatement: "Redo the movie split." }, {
        kind: "shared_expense", ref: "movie-v2", txnId: null, date: "2026-09-13", description: "Movie tickets", categoryId: "miscellaneous", paidBy: "Priya", total: "900.00", split: { method: "personal_share", others: ["Priya"], personalShare: "450.00" }, userStatement: "My movie share was actually 450.",
      });
      const t2 = new Date(NOW.getTime() + 2000);
      const p = buildPreview(ws, "2026-09", t2);
      expect(p.totals).toMatchObject({ expensesMinor: minor(v2exp.expenses as string), netSavingsMinor: minor(v2exp.netSavings as string), savingsRatePercent: v2exp.savingsRatePercent });
      ws = approveMonthFromPreview(recordPreview(ws, p), "2026-09", { previewHash: p.hash, userStatement: "Yes, approve version 2.", now: t2 });
      const versions = ws.engine.closures["2026-09"].versions;
      expect(versions.map((v) => v.version)).toEqual([1, 2]);
      expect(versions[0].totals.expensesMinor).toBe(minor(SEP.expenses as string));
      expect(versions[1].totals.expensesMinor).toBe(minor(v2exp.expenses as string));
    });
  });
});

describe("source inventory, categories and safeguards", () => {
  const fresh = () => createWorkspace(onboardingInput.parse(json("scenario/onboarding.json")), "2026-09", NOW);

  it("never treats a missing statement as zero spending", () => {
    let ws = updateInventory(fresh(), { month: "2026-09", accountId: "orbit-card", action: "missing", userStatement: "I can't download the card statement.", now: NOW });
    expect(gateStatus(ws, "2026-09").sources.problems.join()).toMatch(/Orbit Rewards Credit Card: missing/);
    ws = updateInventory(ws, { month: "2026-09", accountId: "wanderlust-usd", action: "no_activity", userStatement: "I didn't use the travel card.", now: NOW });
    expect(ws.months["2026-09"].inventory["wanderlust-usd"].status).toBe("no_activity");
    expect(ws.engine.resolutions.coverage["2026-09|wanderlust-usd"]).toBe("no_activity");
    expect(() => updateInventory(ws, { month: "2026-09", accountId: "lotus-savings", action: "confirm_coverage", userStatement: "yes", now: NOW })).toThrow(/No document/);
  });

  it("does not prove coverage from row dates alone", async () => {
    const doc = await csvDoc("lotus-bank-savings-2026-09.csv");
    const ws = extractTabular(fresh(), { fileName: doc.name, fingerprint: doc.fingerprint, kind: "csv", sheet: null, rows: doc.rows, searchableText: doc.text, accountId: "lotus-savings", month: "2026-09", documentType: "bank statement", now: NOW }).ws;
    expect(ws.months["2026-09"].inventory["lotus-savings"].status).toBe("received");
    expect(() => extractTabular(fresh(), { fileName: doc.name, fingerprint: doc.fingerprint, kind: "csv", sheet: null, rows: doc.rows, searchableText: doc.text, accountId: "lotus-savings", month: "2026-09", documentType: "bank statement", period: { start: "2026-09-01", end: "2026-09-30", evidence: "Statement Period,01/08/2026 to 31/08/2026" }, now: NOW })).toThrow(/does not appear/);
  });

  it("adds, renames, redefines, merges and archives categories without touching approved months", () => {
    let ws = fresh();
    ws = applyCategoryOp(ws, { op: "add", id: "pets", name: "Pets", description: "Pet food and vet", parentId: null, userStatement: "Add Pets" }, NOW);
    ws = applyCategoryOp(ws, { op: "rename", id: "food", name: "Eating out", userStatement: "Call Food 'Eating out'" }, NOW);
    ws = applyCategoryOp(ws, { op: "redefine", id: "pets", description: "Pet food, grooming and vet bills", userStatement: "Pets includes grooming" }, NOW);
    ws = applyCategoryOp(ws, { op: "merge", id: "healthcare", into: "pets", userStatement: "merge" }, NOW);
    expect(ws.categoryMeta.healthcare.mergedInto).toBe("pets");
    expect(ws.engine.categories.find((c) => c.id === "healthcare")!.archived).toBe(true);
    expect(ws.engine.categories.find((c) => c.id === "food")!.name).toBe("Eating out");
    // Foundation categories are editable defaults; only those the policies rely on (Rent, Miscellaneous) cannot be archived or merged away.
    expect(applyCategoryOp(ws, { op: "archive", id: "food", userStatement: "I don't need Food" }, NOW).engine.categories.find((c) => c.id === "food")!.archived).toBe(true);
    expect(() => applyCategoryOp(ws, { op: "merge", id: "rent", into: "household", userStatement: "x" }, NOW)).toThrow(/accounting policies/);
    expect(() => applyCategoryOp(ws, { op: "archive", id: "miscellaneous", userStatement: "x" }, NOW)).toThrow(SkillError);
    ws = applyCategoryOp(ws, { op: "archive", id: "pets", userStatement: "Archive pets" }, NOW);
    expect(ws.engine.categories.find((c) => c.id === "pets")!.archived).toBe(true);
  });

  it("refuses a manual entry that may duplicate an imported payment unless the user confirms it is separate", async () => {
    const ws = await runScenario("extracted");
    const entry = { kind: "manual_entry", accountId: "lotus-savings", date: "2026-09-26", description: "Clinic visit", direction: "money_out", amount: "1500.00", evidence: "user message", userStatement: "I paid the clinic 1,500." };
    expect(() => decide(ws, entry)).toThrow(/same amount already exists/);
    const next = decide(ws, { ...entry, notDuplicateConfirmed: true, classification: { type: "personal_expense", categoryId: "healthcare" } });
    expect(next.engine.transactions.at(-1)).toMatchObject({ origin: "manual", extractionMethod: "user_statement" });
  });

  it("asks about the same payment appearing differently worded in two documents", async () => {
    let ws = await runScenario("extracted");
    const text = "Date,Description,Amount,Balance\n2026-09-25,POS 4417 FRESHMART SUPERMKT,-4250.75,1000.00\n";
    ws = extractTabular(ws, { fileName: "lotus-mini.csv", fingerprint: "d".repeat(64), kind: "csv", sheet: null, rows: parseCsvText(text).rows, searchableText: text, accountId: "lotus-savings", month: "2026-09", documentType: "mini statement", positiveMeans: { value: "money_in", userStatement: "Negative is money out." }, now: NOW }).ws;
    const q = generatedQuestions(ws, "2026-09").filter((x) => x.kind === "cross_document_duplicate");
    expect(q).toHaveLength(1);
    expect(q[0].question).toMatch(/same payment/);
  });

  it("keeps the engine's month view consistent with the preview", async () => {
    const ws = await runScenario("decided");
    expect(buildPreview(ws, "2026-09", NOW).totals.expensesMinor).toBe(buildMonthView(ws.engine, "2026-09").draftTotals.expensesMinor);
  });

  it("reads historical XLSX sheets through the same decoder as the app", async () => {
    const doc = await xlsxDoc("expense-tracker-2026-jul-aug.xlsx");
    expect(doc.grids.map((g) => g.name)).toEqual(["Jul 2026", "Aug 2026"]);
    expect(sheetRows(doc.grids[0]).summaryRowIndices.size).toBe(1);
  });
});
