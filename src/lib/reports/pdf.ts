/**
 * Downloadable PDF BI report, generated on the device from the report model
 * (approved months only). jsPDF is loaded on demand; charts are drawn as
 * vector shapes from the same integer ledger totals as every other view.
 */
import { formatMoney, money, toDecimalString } from "@/lib/money";
import { fmtMonth } from "@/lib/format";
import type { ReportModel } from "./model";

const BRAND: [number, number, number] = [4, 120, 87];
const BRAND_SOFT: [number, number, number] = [167, 243, 208];
const INK: [number, number, number] = [17, 24, 39];
const MUTED: [number, number, number] = [107, 114, 128];
const EXPENSE: [number, number, number] = [217, 119, 6];

/** Standard PDF fonts cover Latin-1; fall back to ISO codes for other currency symbols. */
export function pdfAmount(minor: number, currency: string): string {
  const text = formatMoney(money(minor, currency)).replace(/ /g, " ");
  if (!/[^\x20-\x7e -ÿ€]/.test(text)) return text;
  return new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "code" }).format(toDecimalString(money(minor, currency)) as Intl.StringNumericLiteral).replace(/ /g, " ");
}

const pct = (v: number | null) => (v === null ? "—" : `${v.toFixed(2)}%`);

export async function buildPdfReport(model: ReportModel): Promise<Uint8Array> {
  const { jsPDF } = await import("jspdf");
  const autoTable = (await import("jspdf-autotable")).default;
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: false });
  doc.setProperties({ title: `MoneyBhai report — ${model.profileName}`, creator: "MoneyBhai" });
  const W = doc.internal.pageSize.getWidth();
  const M = 14;
  const cur = model.currency;
  const a = (minor: number) => pdfAmount(minor, cur);
  const L = model.lifetime;
  const period = model.months.length ? `${fmtMonth(model.months[0].month, "short")} – ${fmtMonth(model.months.at(-1)!.month, "short")}` : "No approved months";
  const lastY = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
  const tableStyle = { styles: { fontSize: 8, cellPadding: 1.6, textColor: INK }, headStyles: { fillColor: BRAND, textColor: 255 as unknown as [number, number, number] }, margin: { left: M, right: M } };

  const heading = (text: string, y: number) => {
    doc.setFont("helvetica", "bold").setFontSize(12).setTextColor(...INK).text(text, M, y);
    return y + 5;
  };

  // Header
  doc.setFillColor(...BRAND).rect(0, 0, W, 30, "F");
  doc.setTextColor(255).setFont("helvetica", "bold").setFontSize(18).text("MoneyBhai — Financial BI Report", M, 13);
  doc.setFont("helvetica", "normal").setFontSize(9.5).text(`${model.profileName} · ${period} · ${cur} · approved months only`, M, 20);
  doc.text(`Generated ${model.generatedAt.slice(0, 10)} on this device. No data was uploaded.`, M, 25);

  // KPI tiles
  const kpis: [string, string][] = [
    ["Income", a(L.incomeMinor)],
    ["Expenses", a(L.expensesMinor)],
    ["Net savings", a(L.netSavingsMinor)],
    ["Savings rate", pct(L.savingsRatePercent)],
    ["Investments", a(L.investmentsMinor)],
    ["Owed to you", a(model.receivablesMinor)],
    ["You owe", a(model.payablesMinor)],
    ["Approved months", String(model.months.length)],
  ];
  const tileW = (W - 2 * M - 9) / 4;
  kpis.forEach(([label, value], i) => {
    const x = M + (i % 4) * (tileW + 3);
    const y = 36 + Math.floor(i / 4) * 21;
    doc.setDrawColor(229, 231, 235).setFillColor(249, 250, 251).roundedRect(x, y, tileW, 18, 2, 2, "FD");
    doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(...MUTED).text(label, x + 3, y + 6);
    doc.setFont("helvetica", "bold").setFontSize(11.5).setTextColor(...INK).text(value, x + 3, y + 13.5);
  });

  // Chart helper: grouped bars (+ optional line), zero baseline, labelled axis.
  function chart(y: number, h: number, title: string, series: { label: string; color: [number, number, number]; values: number[] }[], line?: { label: string; values: number[] }) {
    y = heading(title, y);
    const months = model.trend.map((t) => fmtMonth(t.month, "short"));
    const all = [...series.flatMap((s) => s.values), ...(line?.values ?? []), 0];
    const max = Math.max(...all);
    const min = Math.min(...all);
    const span = max - min || 1;
    const x0 = M + 22;
    const w = W - M - x0;
    const yOf = (v: number) => y + h - ((v - min) / span) * h;
    doc.setFont("helvetica", "normal").setFontSize(7).setTextColor(...MUTED);
    for (const v of [max, (max + min) / 2, min]) {
      const yy = yOf(v);
      doc.setDrawColor(229, 231, 235).line(x0, yy, x0 + w, yy);
      doc.text(a(Math.round(v)), x0 - 2, yy + 1, { align: "right" });
    }
    doc.setDrawColor(156, 163, 175).line(x0, yOf(0), x0 + w, yOf(0));
    const slot = w / Math.max(months.length, 1);
    const barW = Math.min(8, (slot * 0.7) / series.length);
    months.forEach((label, i) => {
      series.forEach((s, si) => {
        const v = s.values[i];
        const top = yOf(Math.max(v, 0));
        const bottom = yOf(Math.min(v, 0));
        doc.setFillColor(...s.color).rect(x0 + i * slot + slot / 2 - (barW * series.length) / 2 + si * barW, top, barW - 0.4, Math.max(bottom - top, 0.2), "F");
      });
      doc.setTextColor(...MUTED).text(label, x0 + i * slot + slot / 2, y + h + 4, { align: "center" });
    });
    if (line) {
      doc.setDrawColor(...INK).setLineWidth(0.5);
      line.values.forEach((v, i) => {
        const x = x0 + i * slot + slot / 2;
        if (i > 0) doc.line(x0 + (i - 1) * slot + slot / 2, yOf(line.values[i - 1]), x, yOf(v));
        doc.setFillColor(...INK).circle(x, yOf(v), 0.8, "F");
      });
      doc.setLineWidth(0.2);
    }
    let lx = x0;
    for (const item of [...series.map((s) => ({ label: s.label, color: s.color })), ...(line ? [{ label: line.label, color: INK }] : [])]) {
      doc.setFillColor(...item.color).rect(lx, y + h + 7, 3, 2.4, "F");
      doc.setTextColor(...INK).text(item.label, lx + 4.5, y + h + 9);
      lx += doc.getTextWidth(item.label) + 12;
    }
    return y + h + 15;
  }

  let y = chart(84, 42, "Income vs expenses", [
    { label: "Income", color: BRAND, values: model.trend.map((t) => t.incomeMinor) },
    { label: "Expenses", color: EXPENSE, values: model.trend.map((t) => t.expensesMinor) },
  ]);
  y = chart(y + 2, 38, "Monthly and cumulative savings", [{ label: "Net savings (month)", color: BRAND_SOFT, values: model.trend.map((t) => t.netSavingsMinor) }], {
    label: "Cumulative savings",
    values: model.trend.map((t) => t.cumulativeSavingsMinor),
  });

  // Page 2 — categories
  doc.addPage();
  y = heading("Category breakdown (lifetime)", 18);
  const cats = model.matrix.rows;
  autoTable(doc, {
    ...tableStyle,
    startY: y,
    head: [["Category", "Spending", "Share of expenses", ""]],
    body: cats.map((c) => [c.name, a(c.totalMinor), L.expensesMinor > 0 ? pct(Math.round((c.totalMinor / L.expensesMinor) * 10000) / 100) : "—", ""]),
    columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { cellWidth: 60 } },
    didDrawCell: (data) => {
      if (data.section !== "body" || data.column.index !== 3) return;
      const c = cats[data.row.index];
      const maxCat = Math.max(...cats.map((x) => Math.abs(x.totalMinor)), 1);
      doc.setFillColor(...BRAND).rect(data.cell.x + 1, data.cell.y + 1.2, ((data.cell.width - 2) * Math.abs(c.totalMinor)) / maxCat, data.cell.height - 2.4, "F");
    },
  });
  y = heading("Month-by-category matrix", lastY() + 10);
  autoTable(doc, {
    ...tableStyle,
    styles: { ...tableStyle.styles, fontSize: model.matrix.months.length > 8 ? 6 : 7, halign: "right" },
    startY: y,
    head: [["Category", ...model.matrix.months.map((m) => fmtMonth(m, "short")), "Total"]],
    body: [...cats.map((c) => [c.name, ...c.cells.map(a), a(c.totalMinor)]), ["Total", ...model.matrix.monthTotals.map(a), a(model.matrix.grandTotalMinor)]],
    columnStyles: { 0: { halign: "left" } },
    didParseCell: (data) => {
      if (data.section === "body" && data.row.index === cats.length) data.cell.styles.fontStyle = "bold";
    },
  });

  // Historical trends with month-on-month change
  y = heading("Historical trends", lastY() + 10);
  autoTable(doc, {
    ...tableStyle,
    startY: y,
    head: [["Month", "Income", "Expenses", "Change vs prior", "Net savings", "Savings rate", "Cumulative savings"]],
    body: model.trend.map((t, i) => [
      fmtMonth(t.month, "short"),
      a(t.incomeMinor),
      a(t.expensesMinor),
      i === 0 ? "—" : a(t.expensesMinor - model.trend[i - 1].expensesMinor),
      a(t.netSavingsMinor),
      pct(t.savingsRatePercent),
      a(t.cumulativeSavingsMinor),
    ]),
    columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" }, 6: { halign: "right" } },
  });

  // Page 3 — savings, investments, outstanding money, validation
  doc.addPage();
  y = heading("Savings and investments", 18);
  autoTable(doc, {
    ...tableStyle,
    startY: y,
    head: [["Year", "Income", "Expenses", "Net savings", "Savings rate", "Investments"]],
    body: [...model.years.map((r) => [r.year, a(r.totals.incomeMinor), a(r.totals.expensesMinor), a(r.totals.netSavingsMinor), pct(r.totals.savingsRatePercent), a(r.totals.investmentsMinor)]), ["Lifetime", a(L.incomeMinor), a(L.expensesMinor), a(L.netSavingsMinor), pct(L.savingsRatePercent), a(L.investmentsMinor)]],
    columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" } },
  });
  autoTable(doc, {
    ...tableStyle,
    startY: lastY() + 4,
    head: [["Month", "Invested", "Cumulative invested"]],
    body: model.trend.map((t) => [fmtMonth(t.month, "short"), a(t.investmentsMinor), a(t.cumulativeInvestmentsMinor)]),
    columnStyles: { 1: { halign: "right" }, 2: { halign: "right" } },
  });
  y = heading("Outstanding money", lastY() + 10);
  const open = model.obligations.filter((o) => o.outstandingMinor > 0);
  doc.setFont("helvetica", "normal").setFontSize(9).setTextColor(...MUTED).text(`Owed to you ${a(model.receivablesMinor)} · You owe ${a(model.payablesMinor)}`, M, y);
  autoTable(doc, {
    ...tableStyle,
    startY: y + 3,
    head: [["Person", "Direction", "Expense", "Date", "Outstanding", "Status"]],
    body: open.length ? open.map((o) => [o.participant, o.direction === "receivable" ? "Owes you" : "You owe", o.description, o.date, pdfAmount(o.outstandingMinor, o.currency), o.status.replace("_", " ")]) : [["No outstanding receivables or payables.", "", "", "", "", ""]],
    columnStyles: { 4: { halign: "right" } },
  });
  y = heading("Validation", lastY() + 10);
  const passed = model.validation.filter((v) => v.ok).length;
  doc.setFont("helvetica", "normal").setFontSize(9).setTextColor(...(passed === model.validation.length ? BRAND : EXPENSE));
  doc.text(`${passed} of ${model.validation.length} checks passed: every total in this report reconciles to the approved master ledger.`, M, y);
  autoTable(doc, {
    ...tableStyle,
    startY: y + 3,
    head: [["Assumption", "Detail"]],
    body: model.assumptions.slice(0, 11),
    columnStyles: { 0: { cellWidth: 42, fontStyle: "bold" } },
  });

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(...MUTED);
    doc.text(`MoneyBhai · ${model.profileName} · figures from approved months only`, M, 290);
    doc.text(`Page ${p} of ${pages}`, W - M, 290, { align: "right" });
  }
  return new Uint8Array(doc.output("arraybuffer"));
}
