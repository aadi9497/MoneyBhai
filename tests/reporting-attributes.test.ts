/**
 * Live-acceptance regressions (synthetic data only):
 *  - exact personal amounts without counterparties or money owed;
 *  - expense-bearing payments also reported in Other Entries, counted once;
 *  - consolidated payments keep their components;
 *  - specific exclusion/adjustment reasons in every output;
 *  - assigned accounting dates distinguished from transaction dates;
 *  - revisions keep the new attributes exact.
 */
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { profileObligations } from "@/lib/finance/reconcile";
import { readWorkbook } from "@/lib/files/xlsx";
import { parseCsvText } from "@/lib/finance/csv";
import {
  applyDecisions,
  approveMonthFromPreview,
  buildConsolidatedWorkbook,
  buildOfficialModel,
  buildOutputs,
  buildPreview,
  cancelRevisionWithReason,
  clarificationsInput,
  confirmSourceGate,
  createWorkspace,
  decisionInput,
  extractTabular,
  onboardingInput,
  recordClarifications,
  recordPreview,
  renderPreviewMarkdown,
  reopenMonthWithReason,
  restoreMoneyBhaiWorkbook,
  updateInventory,
  validateConsolidatedWorkbook,
  type Workspace,
} from "@/lib/reconciliation";

const NOW = new Date("2026-10-02T09:00:00Z");
const at = (s: number) => new Date(NOW.getTime() + s * 1000);
const M = "2026-09";

const ONBOARDING = {
  profile: { id: "sam-synthetic", alias: "Sam (synthetic)", country: "US", baseCurrency: "USD", timezone: "America/Chicago", sharedHousing: false, cashPolicy: "withdrawal_expense", sharedExpenseQuestionThreshold: null },
  accounts: [
    { id: "zen-checking", alias: "Zen Checking (fictional)", kind: "bank", currency: "USD", institution: "Zen Bank (fictional)", last4: "1111", documentTypes: ["CSV"] },
    { id: "manual", alias: "Other / Manual", kind: "wallet", currency: "USD", institution: null, last4: null, documentTypes: [], requiresStatements: false },
  ],
  incomeSources: [{ id: "salary", name: "Salary — Acme (fictional)", kind: "salary", keywords: ["ACME PAYROLL"] }],
  categories: [],
  rules: [],
  userStatement: "Synthetic onboarding.",
};

const CSV = [
  "Date,Description,Amount,Balance",
  "09/01/2026,ACME PAYROLL,3000.00,3000.00",
  "09/05/2026,Zelle payment to PAT EXAMPLE 001,-40.00,2960.00",
  "09/06/2026,Zelle payment to PAT EXAMPLE 002,-10.00,2950.00",
  "09/06/2026,Zelle payment to 5550001111 003,-2.00,2948.00",
  "09/08/2026,BLUE HERON CAFE,-20.00,2928.00",
  "09/09/2026,GADGET STORE RETURN,30.00,2958.00",
].join("\n");

const decide = (ws: Workspace, t: Date, ...raw: unknown[]) => applyDecisions(ws, raw.map((r) => decisionInput.parse(r)), t).ws;
const idOf = (ws: Workspace, description: string) => ws.engine.transactions.find((x) => x.description.startsWith(description))!.id;
const misc = { type: "personal_expense", categoryId: "miscellaneous", incomeSourceId: null };

function prepared(): Workspace {
  let ws = createWorkspace(onboardingInput.parse(ONBOARDING), M, NOW);
  ws = extractTabular(ws, { fileName: "zen-2026-09.csv", fingerprint: "f".repeat(64), kind: "csv", sheet: null, rows: parseCsvText(CSV).rows, searchableText: CSV, accountId: "zen-checking", month: M, documentType: "bank CSV", dateFormat: { value: "MM/DD/YYYY", userStatement: "Dates are month/day/year." }, now: NOW }).ws;
  ws = updateInventory(ws, { month: M, accountId: "zen-checking", action: "confirm_coverage", userStatement: "It covers all of September.", now: NOW });
  ws = confirmSourceGate(ws, M, "That is everything for September.", NOW);
  ws = recordClarifications(
    ws,
    M,
    clarificationsInput.parse({
      answers: [
        { id: "mandatory:additional_sources", answer: "No." },
        { id: "mandatory:housing", answer: "None this month.", finalPersonalHousing: "0.00" },
        { id: "mandatory:shared", answer: "Blue Heron Cafe: my final personal share is 8.25." },
        { id: "mandatory:reimbursements", answer: "No." },
        { id: "mandatory:manual_items", answer: "Internet 15.00, no date — use month-end." },
        { id: "mandatory:other", answer: "No." },
      ],
    }),
    NOW,
  );
  const pat = idOf(ws, "Zelle payment to PAT EXAMPLE 001");
  const cafe = idOf(ws, "BLUE HERON CAFE");
  return decide(
    ws,
    at(1),
    { kind: "classify", txnId: pat, classification: misc, userStatement: "Pat: Miscellaneous expense and Other Entries – Sent." },
    { kind: "report_movement", txnId: pat, report: "sent", userStatement: "Pat: Miscellaneous expense and Other Entries – Sent." },
    { kind: "consolidate", txnIds: [idOf(ws, "Zelle payment to PAT EXAMPLE 002"), idOf(ws, "Zelle payment to 5550001111")], description: "Zelle to Pat (two payments consolidated)", accountId: "zen-checking", date: "2026-09-06", classification: { type: "money_sent", categoryId: null, incomeSourceId: null }, confirmConsolidation: true, userStatement: "Combine the 10 and the 2 into one Sent entry; not an expense." },
    { kind: "classify", txnId: cafe, classification: { type: "personal_expense", categoryId: "food", incomeSourceId: null }, userStatement: "Cafe is Food." },
    { kind: "personal_share", txnId: cafe, personalShare: "8.25", userStatement: "My exact final personal share is 8.25." },
    { kind: "exclude", txnId: idOf(ws, "GADGET STORE RETURN"), reason: "Refund already incorporated in a previous month", userStatement: "Exclude it; August already counted it." },
    { kind: "manual_entry", accountId: "manual", date: "2026-09-30", description: "Internet — personal amount", direction: "money_out", amount: "15.00", currency: "USD", classification: misc, evidence: "user message", dateBasis: "assigned", userStatement: "Internet 15.00, no date — use month-end." },
  );
}

describe("exact personal amounts", () => {
  it("count only the confirmed amount, keep the original, and create no counterparty, receivable or payable", () => {
    const ws = prepared();
    const p = buildPreview(ws, M, at(2));
    const cafe = p.expensesByCategory.find((c) => c.categoryId === "food")!.rows[0];
    expect(cafe).toMatchObject({ expenseMinor: 825, baseAmountMinor: -2000, personalShareMinor: 825, adjustmentReason: "Original expense adjusted to your final personal share" });
    expect(p.personalShares).toEqual([expect.objectContaining({ kind: "personal", originalMinor: 2000, personalMinor: 825, reason: "Original expense adjusted to your final personal share" })]);
    expect(ws.engine.sharedExpenses).toEqual([]);
    expect(ws.engine.settlements).toEqual([]);
    expect(profileObligations(ws.engine).list).toEqual([]);
    expect(p.adjustments.find((a) => a.kind === "Personal amount")?.detail).toMatch(/20\.00 USD → 8\.25 USD counted.*no receivable or payable/);
  });

  it("is refused for money coming in, amounts above the payment, and housing bills; and is flagged if the transaction stops being a personal expense", () => {
    const ws = prepared();
    const ret = idOf(ws, "GADGET STORE RETURN");
    const cafe = idOf(ws, "BLUE HERON CAFE");
    expect(() => decide(ws, at(3), { kind: "personal_share", txnId: ret, personalShare: "1.00", userStatement: "x" })).toThrow(/only to money paid out/);
    expect(() => decide(ws, at(3), { kind: "remove_personal_share", txnId: cafe, userStatement: "undo" }, { kind: "personal_share", txnId: cafe, personalShare: "20.01", userStatement: "x" })).toThrow(/cannot be more than the amount paid/);
    const asRent = decide(ws, at(3), { kind: "remove_personal_share", txnId: cafe, userStatement: "undo" }, { kind: "classify", txnId: cafe, classification: { type: "personal_expense", categoryId: "rent", incomeSourceId: null }, userStatement: "rent" });
    expect(() => decide(asRent, at(4), { kind: "personal_share", txnId: cafe, personalShare: "5.00", userStatement: "x" })).toThrow(/housing_share/);
    const moved = decide(ws, at(3), { kind: "classify", txnId: cafe, classification: { type: "money_sent", categoryId: null, incomeSourceId: null }, userStatement: "it was money sent" });
    const p = buildPreview(moved, M, at(4));
    expect(p.readyForApproval).toBe(false);
    expect(p.expensesByCategory.find((c) => c.categoryId === "food")).toBeUndefined();
  });
});

describe("Other Entries reporting attribute", () => {
  it("lists an expense paid to a person under both Expenses and Other Entries – Sent, counting it once in expenditure", () => {
    const ws = prepared();
    const p = buildPreview(ws, M, at(2));
    expect(p.totals).toMatchObject({ expensesMinor: 4000 + 825 + 1500, otherSentMinor: 1200, reportedSentMinor: 4000, otherEntriesSentMinor: 5200, incomeMinor: 300000 });
    expect(p.totals.netSavingsMinor).toBe(300000 - (4000 + 825 + 1500));
    expect(p.otherSent.map((r) => [r.description, r.otherSentMinor, r.reportedSentMinor, r.expenseMinor])).toEqual([
      ["Zelle payment to PAT EXAMPLE 001", 0, 4000, 4000],
      ["Zelle to Pat (two payments consolidated)", 1200, 0, 0],
    ]);
    expect(p.validation.filter((v) => !v.ok)).toEqual([]);
    expect(p.validation.map((v) => v.check)).toContain("Payments reported in Other Entries count at most once in expenditure");
    const md = renderPreviewMarkdown(p);
    expect(md).toMatch(/Other Entries – Sent \| 52\.00 \(of which 40\.00 also counted as expenses — counted once in expenditure\)/);
    expect(md).toMatch(/Also counted as Personal expense \/ Miscellaneous — 40\.00 in totals/);
  });

  it("refuses reports in the wrong direction and blocks approval when the disposition cannot carry one", () => {
    const ws = prepared();
    expect(() => decide(ws, at(3), { kind: "report_movement", txnId: idOf(ws, "ACME PAYROLL"), report: "sent", userStatement: "x" })).toThrow(/Only money paid out/);
    const pat = idOf(ws, "Zelle payment to PAT EXAMPLE 001");
    const transfer = decide(ws, at(3), { kind: "classify", txnId: pat, classification: { type: "internal_transfer", categoryId: null, incomeSourceId: null }, userStatement: "own account" });
    const p = buildPreview(transfer, M, at(4));
    expect(p.totals.reportedSentMinor).toBe(0);
    expect(p.readyForApproval).toBe(false);
  });
});

describe("reasons, components and dates in every output", () => {
  it("keeps specific reasons, consolidated components and assigned dates in the preview", () => {
    const ws = prepared();
    const p = buildPreview(ws, M, at(2));
    expect(p.readyForApproval).toBe(true);
    const reasons = Object.fromEntries(p.exclusions.map((r) => [r.description, r.reason]));
    expect(reasons["GADGET STORE RETURN"]).toBe("Excluded by you: Refund already incorporated in a previous month");
    expect(reasons["Zelle payment to PAT EXAMPLE 002"]).toMatch(/^Excluded by you: Consolidated into m_/);
    expect(reasons["Zelle payment to 5550001111 003"]).toMatch(/^Excluded by you: Consolidated into m_/);
    expect(p.exclusions.map((r) => r.reason)).not.toContain("Your correction for this transaction.");
    const internet = p.expensesByCategory.find((c) => c.categoryId === "miscellaneous")!.rows.find((r) => r.description.startsWith("Internet"))!;
    expect(internet).toMatchObject({ dateSource: "assigned", date: "2026-09-30" });
    expect(p.adjustments.find((a) => a.kind === "Assigned accounting date")?.detail).toMatch(/not a verified transaction date/);
    expect(renderPreviewMarkdown(p)).toMatch(/2026-09-30 \(assigned accounting date\) \| Internet/);
    expect(p.counts).toMatchObject({ expenseEntries: 3, incomeEntries: 1, otherEntriesSent: 2, exclusions: 3, transactions: 8 });
  });

  it("carries them into the approved ledger, JSON outputs and the validated workbook, and restores them exactly", async () => {
    let ws = prepared();
    const p = buildPreview(ws, M, at(2));
    ws = approveMonthFromPreview(recordPreview(ws, p), M, { previewHash: p.hash, userStatement: "Yes, I approve this preview as final.", now: at(3) });
    const model = buildOfficialModel(ws, at(4));
    expect(model.validation.filter((v) => !v.ok)).toEqual([]);
    const sep = model.months[0];
    expect(sep.totals).toMatchObject({ otherEntriesSentMinor: 5200, reportedSentMinor: 4000, otherSentMinor: 1200 });
    // Every active category is reported, including those with no spending.
    expect(sep.categoryTotals.map((c) => c.categoryId).sort()).toEqual(["food", "household", "miscellaneous", "rent", "shopping", "transport"]);
    expect(model.matrix.rows.find((r) => r.categoryId === "rent")).toMatchObject({ totalMinor: 0 });
    const tx = buildOutputs(ws, model)["transactions.json"] as { entries: { description: string; reason: string; reportedSentMinor: number; personalShareMinor: number | null; dateSource: string; userConfirmed: string[] }[] };
    const byDesc = (d: string) => tx.entries.find((e) => e.description.startsWith(d))!;
    expect(byDesc("BLUE HERON CAFE")).toMatchObject({ personalShareMinor: 825, userConfirmed: ["personal_share"] });
    expect(byDesc("Zelle payment to PAT EXAMPLE 001")).toMatchObject({ reportedSentMinor: 4000, userConfirmed: ["other_entries_report"] });
    expect(byDesc("Internet")).toMatchObject({ dateSource: "assigned", userConfirmed: ["assigned_accounting_date"] });
    expect(byDesc("GADGET STORE RETURN").reason).toBe("Excluded by you: Refund already incorporated in a previous month");

    const bytes = await buildConsolidatedWorkbook(ws, model);
    const checks = await validateConsolidatedWorkbook(bytes, model);
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    expect(checks.map((c) => c.check)).toContain("Other Entries sheet: Sent = lifetime Other Entries – Sent");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    const other = wb.getWorksheet("Other Entries")!;
    const header = (other.getRow(1).values as unknown[]).slice(1).map(String);
    const total = other.getRow(other.actualRowCount).getCell(header.indexOf("Sent") + 1).value as { result: number };
    expect(total.result).toBe(52);

    // Restoring the produced workbook keeps the new attributes exactly.
    const fresh = createWorkspace(onboardingInput.parse(ONBOARDING), "2026-10", NOW);
    const restored = restoreMoneyBhaiWorkbook(fresh, { fileName: "MoneyBhai-sam.xlsx", fingerprint: "a".repeat(64), sheets: await readWorkbook(bytes), userStatement: "Restore my workbook.", now: NOW });
    const entries = restored.ws.engine.closures[M].versions[0].entries;
    const strip = (e: (typeof entries)[number]) => [e.txnId, e.expenseMinor, e.otherSentMinor, e.reportedSentMinor, e.personalShareMinor, e.dateSource, e.reason];
    expect(entries.map(strip).sort()).toEqual(ws.engine.closures[M].versions[0].entries.map(strip).sort());
    expect(restored.ws.engine.closures[M].versions[0].totals.otherEntriesSentMinor).toBe(5200);
  });

  it("revisions keep the approved version official and a cancelled revision restores the attributes exactly", () => {
    let ws = prepared();
    const p = buildPreview(ws, M, at(2));
    ws = approveMonthFromPreview(recordPreview(ws, p), M, { previewHash: p.hash, userStatement: "Yes, I approve this preview as final.", now: at(3) });
    const reopened = reopenMonthWithReason(ws, M, "Pat payment was not an expense", "Please reopen September.", at(4));
    const pat = idOf(reopened, "Zelle payment to PAT EXAMPLE 001");
    const edited = decide(reopened, at(5), { kind: "report_movement", txnId: pat, report: null, userStatement: "Remove the report." }, { kind: "remove_personal_share", txnId: idOf(reopened, "BLUE HERON CAFE"), userStatement: "Count the full cafe bill." });
    const draft = buildPreview(edited, M, at(6));
    expect(draft.revision?.official).toMatchObject({ otherEntriesSentMinor: 5200, expensesMinor: 6325 });
    expect(draft.totals).toMatchObject({ otherEntriesSentMinor: 1200, expensesMinor: 7500 });
    expect(buildOfficialModel(edited, at(6)).months[0].totals.otherEntriesSentMinor).toBe(5200);
    const cancelled = cancelRevisionWithReason(edited, M, "Keep the approved version.", at(7));
    const strip = (w: Workspace) => ({ ...w.engine, audit: [], closures: {} });
    expect(strip(cancelled)).toEqual(strip(reopened));
    expect(cancelled.engine.resolutions.movementReports?.[pat]).toBe("sent");
  });
});
