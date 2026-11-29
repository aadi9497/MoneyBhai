/**
 * Downloadable PDF report, generated on the device from the same overview
 * model as the Overview screen (approved ledger, same filters). jsPDF is loaded
 * on demand; charts are vector shapes from the same integer totals.
 * No Money Owed or outstanding-balance sections (out of scope).
 */
import type { OverviewModel } from "@/lib/app/overview";
import { fmtMonth } from "@/lib/format";
import { formatMoney, money, toDecimalString } from "@/lib/money";

const BRAND: [number, number, number] = [4, 120, 87];
const INK: [number, number, number] = [17, 24, 39];
const MUTED: [number, number, number] = [107, 114, 128];
const EXPENSE: [number, number, number] = [217, 119, 6];

/** Standard PDF fonts cover Latin-1; fall back to ISO codes for other currency symbols. */
export function pdfAmount(minor: number, currency: string): string {
  const text = formatMoney(money(minor, currency)).replace(/ /g, " ");
  if (!/[^\x20-\x7e -ÿ€]/.test(text)) return text;
  return new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "code" }).format(toDecimalString(money(minor, currency)) as Intl.StringNumericLiteral).replace(/ /g, " ");
}

const pct = (v: number | null) => (v === null ? "-" : `${v.toFixed(2)}%`);
/** The standard PDF fonts have no em/en dash or curly quotes: use their plain equivalents so labels stay readable. */
const plainText = (t: string) => t.replace(/[—–]/g, "-").replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/…/g, "...");

export interface PdfInput {
  profileName: string;
  generatedAt: string;
  model: OverviewModel;
  /** Insights with their source label (e.g. "Calculated by MoneyBhai (no AI)"). */
  insights: { title: string; text: string; source: string }[];
}

export async function buildPdfReport({ profileName, generatedAt, model, insights }: PdfInput): Promise<Uint8Array> {
  const { jsPDF } = await import("jspdf");
  const autoTable = (await import("jspdf-autotable")).default;
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: false });
  doc.setProperties({ title: `MoneyBhai report — ${profileName}`, creator: "MoneyBhai" });
  const W = doc.internal.pageSize.getWidth();
  const M = 14;
  const cur = model.currency;
  const a = (minor: number) => pdfAmount(minor, cur);
  const T = model.totals;
  const lastY = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
  const table = { styles: { fontSize: 8, cellPadding: 1.6, textColor: INK }, headStyles: { fillColor: BRAND, textColor: 255 as unknown as [number, number, number] }, margin: { left: M, right: M } };
  const heading = (text: string, y: number) => (doc.setFont("helvetica", "bold").setFontSize(12).setTextColor(...INK).text(text, M, y), y + 5);

  doc.setFillColor(...BRAND).rect(0, 0, W, 30, "F");
  doc.setTextColor(255).setFont("helvetica", "bold").setFontSize(18).text("MoneyBhai — Financial Report", M, 13);
  doc.setFont("helvetica", "normal").setFontSize(9.5).text(`${profileName} · ${model.periodLabel} · ${cur} · approved months only`, M, 20);
  doc.text(`Generated ${generatedAt.slice(0, 10)} on this device. No data was uploaded.`, M, 25);

  const kpis: [string, string][] = [
    ["Income", a(T.incomeMinor)], ["Personal expenditure", a(T.expensesMinor)], ["Net savings", a(T.netSavingsMinor)], ["Savings rate", pct(T.savingsRatePercent)],
    ["Investments (net)", a(T.investmentsMinor)], ["Money sent", a(T.otherEntriesSentMinor ?? T.otherSentMinor)], ["Money received", a(T.otherEntriesReceivedMinor ?? T.otherReceivedMinor)], ["Other credits", a(T.rewardsMinor)],
  ];
  const tileW = (W - 2 * M - 9) / 4;
  kpis.forEach(([label, value], i) => {
    const x = M + (i % 4) * (tileW + 3);
    const y = 36 + Math.floor(i / 4) * 18;
    doc.setDrawColor(229, 231, 235).setFillColor(250, 250, 249).roundedRect(x, y, tileW, 15, 2, 2, "FD");
    doc.setTextColor(...MUTED).setFontSize(7.5).text(label, x + 3, y + 5);
    doc.setTextColor(...INK).setFont("helvetica", "bold").setFontSize(11).text(value, x + 3, y + 11.5);
    doc.setFont("helvetica", "normal");
  });

  let y = heading("Expenditure by category", 80);
  const maxCat = Math.max(1, ...model.categories.map((c) => c.totalMinor));
  for (const c of model.categories) {
    doc.setTextColor(...INK).setFontSize(8).text(c.name, M, y + 3);
    const w = (Math.max(c.totalMinor, 0) / maxCat) * (W - 2 * M - 70);
    doc.setFillColor(...EXPENSE).rect(M + 38, y, Math.max(w, 0.3), 3.5, "F");
    doc.setTextColor(...MUTED).text(a(c.totalMinor), W - M, y + 3, { align: "right" });
    y += 5.5;
  }

  autoTable(doc, { ...table, startY: y + 4, head: [["Month", "Income", "Expenditure", "Net savings", "Savings rate", "Investments", "Cumulative savings"]], body: model.months.map((m) => [fmtMonth(m.month, "short"), a(m.totals.incomeMinor), a(m.totals.expensesMinor), a(m.totals.netSavingsMinor), pct(m.totals.savingsRatePercent), a(m.totals.investmentsMinor), a(m.cumulativeSavingsMinor)]) });
  if (model.matrix.months.length) {
    autoTable(doc, { ...table, startY: lastY() + 6, head: [["Category", ...model.matrix.months.map((m) => fmtMonth(m, "short")), "Total"]], body: model.matrix.rows.map((r) => [r.name, ...r.cells.map(a), a(r.totalMinor)]) });
  }
  const incomeRows = model.entries.filter((e) => e.incomeMinor !== 0);
  if (incomeRows.length) autoTable(doc, { ...table, startY: lastY() + 6, head: [["Date", "Income", "Account", "Amount"]], body: incomeRows.map((e) => [e.date, e.description, e.accountName, a(e.incomeMinor)]) });
  const other = model.entries.filter((e) => e.otherSentMinor || e.otherReceivedMinor || e.reportedSentMinor || e.reportedReceivedMinor || e.rewardsMinor || e.investmentMinor);
  if (other.length) {
    autoTable(doc, { ...table, startY: lastY() + 6, head: [["Date", "Other entries and investments", "Type", "Amount"]], body: other.map((e) => [e.date, e.description, e.typeLabel, a(e.otherReceivedMinor + (e.reportedReceivedMinor ?? 0) - e.otherSentMinor - (e.reportedSentMinor ?? 0) + e.rewardsMinor + e.investmentMinor)]) });
  }
  if (insights.length) {
    autoTable(doc, { ...table, startY: lastY() + 6, head: [["Insight", "", "Source"]], body: insights.map((i) => [plainText(i.title), plainText(i.text), plainText(i.source)]), columnStyles: { 1: { cellWidth: 110 } } });
  }
  doc.setTextColor(...MUTED).setFontSize(8).text(`${model.validationOk ? `All ${model.validationCount} ledger checks passed.` : "Validation failed — do not rely on this report."} Figures come from approved months only${model.draftMonths.length ? `; draft months not included: ${model.draftMonths.map((m) => fmtMonth(m, "short")).join(", ")}` : ""}.`, M, Math.min(lastY() + 8, doc.internal.pageSize.getHeight() - 8));
  return new Uint8Array(doc.output("arraybuffer"));
}
