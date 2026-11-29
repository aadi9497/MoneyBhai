import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const tracked = (() => {
  try {
    return execSync("git ls-files --cached --others --exclude-standard", { encoding: "utf8" }).split("\n").filter(Boolean);
  } catch {
    return [];
  }
})();

describe("repository hygiene", () => {
  it("does not track environment files other than .env.example", () => {
    expect(tracked.filter((f) => /(^|\/)\.env(\.|$)/.test(f) && !f.endsWith(".env.example"))).toEqual([]);
  });

  it("never tracks reconciliation workspaces or private documents", () => {
    expect(tracked.filter((f) => /^moneybhai-(workspace|workspaces|documents)\//.test(f))).toEqual([]);
    const ignore = readFileSync(".gitignore", "utf8");
    for (const dir of ["moneybhai-workspace/", "moneybhai-workspaces/", "moneybhai-documents/"]) expect(ignore).toContain(dir);
  });

  it("keeps .env.example as placeholders only", () => {
    const lines = readFileSync(".env.example", "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line, line).toMatch(/^[A-Z_]+=$/);
  });

  it("contains no obvious secrets in tracked text files", () => {
    const patterns = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bsk-[A-Za-z0-9]{20,}/, /\beyJhbGciOi[A-Za-z0-9_-]{20,}/, /\bAIza[0-9A-Za-z_-]{35}\b/, /\bghp_[A-Za-z0-9]{30,}/];
    for (const file of tracked) {
      if (!existsSync(file) || /\.(png|ico|jpg|lock)$/.test(file) || file === "package-lock.json") continue;
      const text = readFileSync(file, "utf8");
      for (const pattern of patterns) expect(text, `${file} matches ${pattern}`).not.toMatch(pattern);
    }
  });

  it("never stores original statement uploads in the app (no upload code paths)", () => {
    const sources = tracked.filter((f) => f.startsWith("src/") && /\.(ts|tsx)$/.test(f) && existsSync(f));
    for (const file of sources) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/fetch\([^)]*,\s*\{[^}]*method:\s*["']POST/);
      expect(text, file).not.toMatch(/\.storage\.from\(/);
    }
  });
});
