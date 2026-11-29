/**
 * Decode an XLSX file into cell grids, locally (browser or Node). The file is
 * never uploaded. ExcelJS is loaded on demand so it stays out of the main bundle.
 */
import type { CellValue, SheetGrid } from "@/lib/finance/workbook";

type RawCell = unknown;

function decode(raw: RawCell): { value: CellValue; formula: boolean } {
  if (raw === null || raw === undefined) return { value: null, formula: false };
  if (raw instanceof Date || typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") return { value: raw, formula: false };
  const obj = raw as Record<string, unknown>;
  if ("formula" in obj || "sharedFormula" in obj) return { value: decode(obj.result).value, formula: true };
  if (Array.isArray(obj.richText)) return { value: (obj.richText as { text: string }[]).map((t) => t.text).join(""), formula: false };
  if (typeof obj.text === "string") return { value: obj.text, formula: false };
  if ("error" in obj) return { value: null, formula: false };
  return { value: String(raw), formula: false };
}

export async function readWorkbook(data: ArrayBuffer | Uint8Array): Promise<SheetGrid[]> {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(data as ArrayBuffer);
  } catch {
    throw new Error("This file could not be read as an Excel workbook (.xlsx).");
  }
  return workbook.worksheets.map((sheet) => {
    const rows: CellValue[][] = [];
    const formulaRows: number[] = [];
    const formulas: Record<number, Record<number, string>> = {};
    for (let r = 1; r <= sheet.rowCount; r++) {
      const row = sheet.getRow(r);
      const cells: CellValue[] = [];
      let hasFormula = false;
      for (let c = 1; c <= Math.max(row.cellCount, 0); c++) {
        const cell = row.getCell(c);
        const { value, formula } = decode(cell.value);
        cells[c - 1] = value;
        if (formula) {
          hasFormula = true;
          // ExcelJS translates shared formulas for each clone cell (e.g. "A15+1" for the cell below "A14+1").
          (formulas[r - 1] ??= {})[c - 1] = String(cell.formula ?? "");
        }
      }
      rows.push(cells);
      if (hasFormula) formulaRows.push(r - 1);
    }
    return { name: sheet.name, rows, formulaRows, formulas };
  });
}

export async function sha256HexBytes(data: ArrayBuffer | Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
