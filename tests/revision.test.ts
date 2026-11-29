/**
 * Approved-month revisions: while a draft revision is in progress the latest
 * approved version stays authoritative in the master ledger, dashboards,
 * analytics and reports; cancelling restores everything; only an explicitly
 * approved revised preview replaces the official version.
 */
import { describe, expect, it } from "vitest";
import { approveMonth, cancelRevision, reopenMonth } from "@/lib/finance/actions";
import { monthFigures, sumTotals } from "@/lib/finance/analytics";
import { buildMonthView, buildTxnViews, masterLedger } from "@/lib/finance/reconcile";
import { buildReportModel } from "@/lib/reports/model";
import {
  approveMonthFromPreview,
  buildConsolidatedWorkbook,
  buildOfficialModel,
  buildOutputs,
  buildPreview,
  cancelRevisionWithReason,
  decisionInput,
  applyDecisions,
  recordPreview,
  renderPreviewMarkdown,
  reopenMonthWithReason,
  validateConsolidatedWorkbook,
  type Workspace,
} from "@/lib/reconciliation";
import { NOW, expected, minor, runScenario } from "./skill-helpers";

const SEP = expected["2026-09"] as Record<string, string>;
const at = (s: number) => new Date(NOW.getTime() + s * 1000);
const decide = (ws: Workspace, t: Date, ...raw: unknown[]) => applyDecisions(ws, raw.map((r) => decisionInput.parse(r)), t).ws;
const approveShown = (ws: Workspace, month: string, t: Date, statement = "Yes, I approve this preview as final.") => {
  const p = buildPreview(ws, month, t);
  return approveMonthFromPreview(recordPreview(ws, p), month, { previewHash: p.hash, userStatement: statement, now: t });
};

/** Every official surface: engine ledger, dashboard figures, report model, skill model and JSON outputs. */
function official(ws: Workspace) {
  const e = ws.engine;
  const views = buildTxnViews(e);
  const figures = monthFigures(e, views, { includeDrafts: false });
  const ledger = masterLedger(e);
  const report = buildReportModel(e, views, NOW);
  const model = buildOfficialModel(ws, NOW);
  const analytics = buildOutputs(ws, model)["analytics.json"] as { lifetime: { expensesMinor: number }; months: { month: string; totals: { expensesMinor: number } }[] };
  const sep = (list: { month: string; totals: { expensesMinor: number } }[]) => list.find((m) => m.month === "2026-09")?.totals.expensesMinor ?? null;
  return {
    ledgerSep: ledger.filter((x) => x.month === "2026-09").reduce((a, x) => a + x.expenseMinor, 0),
    dashboardSep: sep(figures),
    dashboardLifetime: sumTotals(figures.map((f) => f.totals), e.profile.baseCurrency).expensesMinor,
    reportSep: sep(report.months),
    reportLifetime: report.lifetime.expensesMinor,
    reportChecksOk: report.validation.every((v) => v.ok),
    modelSep: sep(model.months),
    modelLifetime: model.lifetime.expensesMinor,
    modelChecksOk: model.validation.every((v) => v.ok),
    analyticsSep: sep(analytics.months),
    analyticsLifetime: analytics.lifetime.expensesMinor,
    version: model.months.find((m) => m.month === "2026-09")?.version,
  };
}
const expectOfficial = (ws: Workspace, sepMinor: number, lifetimeMinor: number, version: number) =>
  expect(official(ws)).toEqual({
    ledgerSep: sepMinor, dashboardSep: sepMinor, dashboardLifetime: lifetimeMinor, reportSep: sepMinor, reportLifetime: lifetimeMinor, reportChecksOk: true,
    modelSep: sepMinor, modelLifetime: lifetimeMinor, modelChecksOk: true, analyticsSep: sepMinor, analyticsLifetime: lifetimeMinor, version,
  });

describe("approved-month revisions", async () => {
  const v1 = approveShown(await runScenario("decided"), "2026-09", at(0));
  const V1_SEP = minor(SEP.expenses);
  const V1_LIFE = minor((expected["lifetime-after-2026-09-v1"] as Record<string, string>).expenses);
  const V2_SEP = minor((expected["2026-09-v2-after-reopen"] as Record<string, string>).expenses);
  const revise = (ws: Workspace, t: Date) =>
    decide(ws, t, { kind: "remove_shared_expense", expense: { ref: "movie" }, userStatement: "Redo the movie split." }, {
      kind: "shared_expense", ref: "movie-v2", txnId: null, date: "2026-09-13", description: "Movie tickets", categoryId: "miscellaneous", paidBy: "Priya", total: "900.00", split: { method: "personal_share", others: ["Priya"], personalShare: "450.00" }, userStatement: "My movie share was actually 450.",
    });

  it("approved v1 is official everywhere", () => expectOfficial(v1, V1_SEP, V1_LIFE, 1));

  const reopened = reopenMonthWithReason(v1, "2026-09", "Movie share correction", "Please reopen September, my movie share was actually 450.", at(10));
  const edited = revise(reopened, at(20));

  it("keeps v1 authoritative after reopening and while the draft is edited", () => {
    expectOfficial(reopened, V1_SEP, V1_LIFE, 1);
    expectOfficial(edited, V1_SEP, V1_LIFE, 1);
    const draft = buildMonthView(edited.engine, "2026-09");
    expect(draft.status).toBe("reopened");
    expect(draft.draftTotals.expensesMinor).toBe(V2_SEP);
    expect(draft.authoritative!.totals.expensesMinor).toBe(V1_SEP);
  });

  it("shows the draft revision against the official version in the preview", () => {
    const p = buildPreview(edited, "2026-09", at(30));
    expect(p.revision).toMatchObject({ fromVersion: 1, official: { expensesMinor: V1_SEP } });
    expect(p.totals.expensesMinor).toBe(V2_SEP);
    expect(renderPreviewMarkdown(p)).toContain("Version 1 remains the official record");
  });

  it("writes a valid workbook during the revision, reporting v1", async () => {
    const model = buildOfficialModel(edited, NOW);
    expect(model.months.find((m) => m.month === "2026-09")).toMatchObject({ version: 1, revisionInProgress: true });
    const checks = await validateConsolidatedWorkbook(await buildConsolidatedWorkbook(edited, model), model);
    expect(checks.filter((c) => !c.ok)).toEqual([]);
  });

  it("cancelling the revision restores the month's records and leaves v1 unchanged", () => {
    const cancelled = cancelRevisionWithReason(edited, "2026-09", "Actually 300 was right, cancel the revision.", at(40));
    expectOfficial(cancelled, V1_SEP, V1_LIFE, 1);
    const closure = cancelled.engine.closures["2026-09"];
    expect(closure.state).toBe("approved");
    expect(closure.versions).toHaveLength(1);
    expect(closure.cancelledRevisions).toHaveLength(1);
    // The working records are exactly as at reopening (no leftover draft edits).
    const strip = (ws: Workspace) => ({ ...ws.engine, audit: [], closures: {} });
    expect(strip(cancelled)).toEqual(strip(reopened));
    expect(cancelled.engine.sharedExpenses.find((x) => x.description === "Movie tickets")!.userShareMinor).toBe(minor("300.00"));
    expect(cancelled.months["2026-09"].revision).toBeNull();
    // A later revision starts again from the approved records.
    const again = reopenMonthWithReason(cancelled, "2026-09", "Second look", "Reopen September again.", at(50));
    expect(buildMonthView(again.engine, "2026-09").draftTotals.expensesMinor).toBe(V1_SEP);
  });

  it("replaces the official version only after the revised preview is explicitly approved", () => {
    const p = buildPreview(edited, "2026-09", at(60));
    const shown = recordPreview(edited, p);
    expect(() => approveMonthFromPreview(shown, "2026-09", { previewHash: p.hash, userStatement: "Looks right but wait", now: at(61) })).toThrow(/not an explicit/);
    expectOfficial(shown, V1_SEP, V1_LIFE, 1);
    const v2 = approveMonthFromPreview(shown, "2026-09", { previewHash: p.hash, userStatement: "Yes, approve the revision.", now: at(62) });
    expectOfficial(v2, V2_SEP, V1_LIFE - V1_SEP + V2_SEP, 2);
    const closure = v2.engine.closures["2026-09"];
    expect(closure.versions.map((v) => v.totals.expensesMinor)).toEqual([V1_SEP, V2_SEP]);
    expect(closure.revision).toBeNull();
    expect(() => cancelRevisionWithReason(v2, "2026-09", "cancel", at(63))).toThrow(/no draft revision/);
  });

  it("refuses a preview generated before the reopening", () => {
    const before = buildPreview(v1, "2026-09", at(5));
    const shown = recordPreview(v1, before);
    const re = reopenMonthWithReason(shown, "2026-09", "x", "Reopen please.", at(10));
    expect(() => approveMonthFromPreview(re, "2026-09", { previewHash: before.hash, userStatement: "Yes", now: at(11) })).toThrow(/reopened after the last preview/);
  });

  it("engine: cancelRevision restores only the reopened month and keeps other months' work", () => {
    let e = reopenMonth(v1.engine, "2026-09", "x", at(10));
    const julyTxns = e.transactions.filter((t) => t.txnDate.startsWith("2026-07")).length;
    e = cancelRevision(e, "2026-09", "never mind", at(20));
    expect(e.transactions.filter((t) => t.txnDate.startsWith("2026-07"))).toHaveLength(julyTxns);
    expect(() => approveMonth(e, "2026-09")).toThrow(/already approved/);
  });
});
