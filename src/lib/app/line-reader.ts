/**
 * Deterministic reader for text statements (PDF text layers, .txt, pasted
 * text) — the no-AI path. It proposes one row per line that starts with a
 * date and ends with an amount; every other line that carries a date or an
 * amount is listed as ignored. The proposal is then checked line by line by
 * the engine's validateInterpretedRows / extractInterpreted, exactly like an
 * AI reading, so nothing unverified is imported.
 */
import { type StatementDateFormat } from "@/lib/dates";
import type { TextPage } from "@/lib/files/pdf";
import { DATE_SCAN, type InterpretedDocument } from "@/lib/reconciliation";

const AMOUNT_END = /([-+−]?\s?(?:[A-Z]{3}\s?|[$€£₹¥]\s?)?\(?[-+]?\d[\d,.' ]*[.,]\d{2}\)?(?:\s?(?:DR|CR|Dr|Cr))?)\s*$/;
const SKIP = /\b(opening|closing|brought forward|carried forward|balance|total|subtotal|period|statement date)\b/i;

export interface LineReaderOptions {
  dateFormat: StatementDateFormat;
  currency: string;
  /** How to read an amount with no sign or DR/CR marker — the user's choice, never guessed. */
  unsigned: "money_out" | "money_in";
}

export function readStatementLines(pages: readonly TextPage[], o: LineReaderOptions): InterpretedDocument {
  const rows: InterpretedDocument["rows"] = [];
  const ignoredLines: InterpretedDocument["ignoredLines"] = [];
  for (const page of pages) {
    for (const { line, text } of page.lines) {
      const dates = [...text.matchAll(new RegExp(DATE_SCAN[o.dateFormat].source, "g"))];
      const amount = AMOUNT_END.exec(text);
      const startsWithDate = dates.length > 0 && text.trim().startsWith(dates[0][0]);
      if (startsWithDate && amount && !SKIP.test(text)) {
        const dateText = dates[0][0];
        const amountText = amount[1].trim();
        const description = text.slice(text.indexOf(dateText) + dateText.length, amount.index).trim().replace(/\s{2,}/g, " ");
        if (description) {
          const negative = /^[-−]|^\(|\bDR\b/i.test(amountText) || /\bDR$/i.test(amountText);
          const positive = /^\+|\bCR$/i.test(amountText);
          const direction = negative ? "money_out" : positive ? "money_in" : o.unsigned;
          const evidence = negative ? (/DR/i.test(amountText) ? "DR marker" : "minus sign") : positive ? (/CR/i.test(amountText) ? "CR marker" : "plus sign") : `unsigned amount — your choice: ${o.unsigned === "money_out" ? "money out" : "money in"}`;
          rows.push({ page: page.page, line, dateText, postingDateText: null, dateKind: "transaction", description, amountText, direction, directionEvidence: evidence, reference: null, bankType: null });
          continue;
        }
      }
      if (dates.length || amount) ignoredLines.push({ page: page.page, line, reason: SKIP.test(text) ? "Balance, total or period line" : "Not read as a transaction line" });
    }
  }
  return { by: "deterministic-line-reader", documentType: "text statement", dateFormat: o.dateFormat, decimalSeparator: ".", currency: o.currency, statementPeriod: null, statedTotals: { openingBalance: null, closingBalance: null, totalMoneyOut: null, totalMoneyIn: null }, rows, ignoredLines };
}
