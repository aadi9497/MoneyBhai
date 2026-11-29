import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import Papa from "papaparse";
import { describe, expect, it } from "vitest";
import { buildFixtureFiles } from "../scripts/generate-demo-fixtures";
import { parseStatementDate, type StatementDateFormat } from "@/lib/dates";
import { parseDecimalAmount } from "@/lib/money";
import { acceptanceExpectedSchema, manifestSchema } from "@/lib/fixtures/schema";
import { FIXTURES } from "./helpers";

const manifest = manifestSchema.parse(JSON.parse(readFileSync(join(FIXTURES, "manifest.json"), "utf8")));

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full) : [full];
  });
}

describe("synthetic fixtures", () => {
  it("match the deterministic generator byte for byte", () => {
    for (const [path, content] of buildFixtureFiles()) {
      expect(readFileSync(join(FIXTURES, path), "utf8"), path).toBe(content);
    }
  });

  it("publish identical sample copies for demo visitors", () => {
    for (const file of manifest.files) {
      const name = file.path.split("/").pop()!;
      expect(readFileSync(join(process.cwd(), "public", "samples", name), "utf8")).toBe(readFileSync(join(FIXTURES, file.path), "utf8"));
    }
  });

  it("have correct fingerprints, row counts, dates and amounts", () => {
    for (const file of manifest.files) {
      const text = readFileSync(join(FIXTURES, file.path), "utf8");
      expect(createHash("sha256").update(text).digest("hex"), file.path).toBe(file.sha256);
      const format = manifest.formats[file.format];
      const rows = Papa.parse<string[]>(text, { delimiter: format.delimiter, skipEmptyLines: true }).data;
      expect(rows[0]).toEqual(format.columns);
      expect(rows.length - 1).toBe(file.rows);
      const currency = manifest.accounts.find((a) => a.id === file.accountId)!.currency;
      for (const row of rows.slice(1)) {
        expect(parseStatementDate(row[0], format.dateFormat as StatementDateFormat).ok, row.join("|")).toBe(true);
        const amounts = row.slice(2).filter((cell) => /\d[.,]\d{2}$/.test(cell));
        for (const amount of amounts) expect(parseDecimalAmount(amount, currency, { decimalSeparator: format.decimalSeparator }).ok).toBe(true);
      }
    }
  });

  it("reference scenario rows that exist", () => {
    for (const scenario of manifest.scenarios) {
      for (const ref of scenario.refs) {
        const file = manifest.files.find((f) => f.path === ref.file)!;
        expect(ref.row).toBeLessThanOrEqual(file.rows);
      }
    }
  });

  it("define internally consistent acceptance expectations", () => {
    const expected = acceptanceExpectedSchema.parse(JSON.parse(readFileSync(join(FIXTURES, "acceptance/expected-results.json"), "utf8")));
    const e = expected.expected;
    expect(Object.values(e.categoryExpensesMinor).reduce((a, b) => a + b, 0)).toBe(e.totalExpensesMinor);
    expect(e.totalIncomeMinor - e.totalExpensesMinor).toBe(e.netSavingsMinor);
    expect(Math.round((e.netSavingsMinor / e.totalIncomeMinor) * 10000) / 100).toBe(e.savingsRatePercent);
  });

  it("contain no real-looking private identifiers", () => {
    for (const path of [...listFiles(FIXTURES), ...listFiles(join(process.cwd(), "public", "samples"))]) {
      const text = readFileSync(path, "utf8");
      // card / account numbers (Number.MAX_SAFE_INTEGER is the app's own "no threshold" value in saved browser state)
      expect(text.replaceAll(String(Number.MAX_SAFE_INTEGER), ""), path).not.toMatch(/\b\d{12,19}\b/);
      expect(text, path).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/); // email addresses
      expect(text, path).not.toMatch(/\b\d{3}-\d{2}-\d{4}\b/); // national ID patterns
    }
  });
});
