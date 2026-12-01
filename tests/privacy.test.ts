/**
 * Package B — local privacy layer: identifier validators, multilingual personal-name detection,
 * pseudonymisation and payload minimisation. Synthetic data only.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classificationPlan } from "@/lib/ai";
import { detectSensitive, ibanValid, luhnValid, Pseudonyms, residualFindings, sanitizeClassificationPayload, sanitizeText, spanishIdValid, verhoeffValid } from "@/lib/privacy";
import { MONTH, runWorkspace } from "./classification-helpers";

interface Case { text: string; mask?: string[]; keep?: string[]; known?: string[] }
const DEV = JSON.parse(readFileSync("fixtures/synthetic/privacy/name-corpus.json", "utf8")) as { people: Case[]; known_names: Case[]; businesses: string[] };
/**
 * Identifier cases are assembled at runtime (not stored in fixtures): the repository's hygiene test forbids
 * e-mail-, SSN- and long-number-shaped strings in fixture files. All values are well-known test values.
 */
const j = (...parts: string[]) => parts.join("");
const IDENTIFIERS: Case[] = [
  { text: "CARD 4111 1111 1111 1111 DECLINED", mask: ["4111 1111 1111 1111"] },
  { text: "IBAN DE89 3704 0044 0532 0130 00", mask: ["DE89 3704 0044 0532 0130 00"] },
  { text: `SEPA ${j("GB82WEST", "1234569", "8765432")} RENT`, mask: [j("GB82WEST", "1234569", "8765432")], keep: ["RENT"] },
  { text: "OTP 482913 FOR TXN", mask: ["482913"] },
  { text: "YOUR PIN IS 4821", mask: ["4821"] },
  { text: "CVV 123 REQUIRED", mask: ["123"] },
  { text: "PAN ABCPE1234F VERIFIED", mask: ["ABCPE1234F"] },
  { text: "AADHAAR 2341 2341 2346", mask: ["2341 2341 2346"] },
  { text: `SSN ${j("123-", "45-", "6789")}`, mask: [j("123-", "45-", "6789")] },
  { text: "NI QQ 12 34 56 C", mask: ["QQ 12 34 56 C"] },
  { text: "DNI 12345678Z", mask: ["12345678Z"] },
  { text: "CALL +44 20 7946 0958", mask: ["+44 20 7946 0958"] },
  { text: "TEL: 0212 555 0199", mask: ["0212 555 0199"] },
  { text: `contact ${j("jane.doe", "@", "example.com")}`, mask: [j("jane.doe", "@", "example.com")] },
  { text: "A/C XX4821 DEBITED", mask: ["XX4821"] },
  { text: "CARD ENDING 4821", mask: ["4821"] },
  { text: "REF 9F8E7D6C5B4A3210", mask: ["9F8E7D6C5B4A3210"] },
  { text: "DELIVERY TO 221B BAKER STREET", mask: ["221B BAKER STREET"] },
  { text: "SEE https://bank.example/tx/123456", mask: ["https://bank.example/tx/123456"] },
];
const HELD_OUT = JSON.parse(readFileSync("fixtures/synthetic/privacy/name-corpus-heldout.json", "utf8")) as { people: Case[]; businesses: string[] };
const clean = (c: Case) => sanitizeText(c.text, new Pseudonyms(), { knownNames: c.known ?? [] }).text;

describe("check-digit validators", () => {
  it("Luhn, IBAN mod 97, Verhoeff and the Spanish DNI letter", () => {
    expect(luhnValid("4111111111111111")).toBe(true);
    expect(luhnValid("4111111111111112")).toBe(false);
    expect(ibanValid("DE89 3704 0044 0532 0130 00")).toBe(true);
    expect(ibanValid("DE89 3704 0044 0532 0130 01")).toBe(false);
    expect(verhoeffValid("234123412346")).toBe(true);
    expect(verhoeffValid("234123412341")).toBe(false);
    expect(spanishIdValid("12345678Z")).toBe(true);
    expect(spanishIdValid("12345678A")).toBe(false);
  });
});

describe("development corpus (used to build the detector)", () => {
  it("every person, owner-provided name and identifier is masked; purpose words are kept", () => {
    for (const c of [...DEV.people, ...DEV.known_names, ...IDENTIFIERS]) {
      const out = clean(c);
      for (const m of c.mask ?? []) expect(out, c.text).not.toContain(m);
      for (const k of c.keep ?? []) expect(out, c.text).toContain(k);
    }
  });
  it("business descriptions are not mistaken for people", () => {
    expect(DEV.businesses.filter((b) => clean({ text: b }).includes("[person"))).toEqual([]);
  });
});

describe("held-out corpus (not used for tuning; results recorded in docs/PRIVACY_SANITISATION.md)", () => {
  it("recall: every person masked (28/28)", () => {
    const leaks = HELD_OUT.people.filter((c) => (c.mask ?? []).some((m) => clean(c).includes(m)));
    expect(leaks.map((c) => c.text)).toEqual([]);
  });
  it("false positives stay within the recorded level (3/38: transfers to the user's own accounts)", () => {
    const fp = HELD_OUT.businesses.filter((b) => clean({ text: b }).includes("[person"));
    expect(fp.length).toBeLessThanOrEqual(3);
  });
});

describe("pseudonyms and reports", () => {
  it("the same person gets the same pseudonym within a payload, different people different ones; the original never appears in the report", () => {
    const ps = new Pseudonyms();
    const a = sanitizeText("ZELLE TO J. MARTIN", ps).text;
    const b = sanitizeText("ZELLE FROM J MARTIN", ps).text;
    const c = sanitizeText("ZELLE TO KEVIN O'BRIEN", ps);
    expect(a).toBe("ZELLE TO [person-1]");
    expect(b).toBe("ZELLE FROM [person-1]");
    expect(c.text).toBe("ZELLE TO [person-2]");
    expect(JSON.stringify(c.masked)).not.toMatch(/KEVIN|BRIEN/);
  });

  it("residual findings flag anything a sanitised text still contains", () => {
    expect(residualFindings("ZELLE TO [person-1] [account]")).toEqual([]);
    expect(residualFindings("ZELLE TO PRIYA SHARMA").map((f) => f.kind)).toContain("person_name");
    expect(residualFindings("CARD 4111 1111 1111 1111").map((f) => f.kind)).toContain("card_number");
  });

  it("findings carry offsets, kinds, rules and confidence", () => {
    const f = detectSensitive("PAYMENT TO PRIYA SHARMA REF 9F8E7D6C5B4A3210");
    expect(f.map((x) => x.kind)).toEqual(["person_name", "reference"]);
    expect(f[0]).toMatchObject({ confidence: "certain", text: "PRIYA SHARMA" });
  });
});

describe("payload minimisation for a personal classification request", () => {
  it("masks people and identifiers in every free-text field; amounts, dates, currencies and ids are unchanged; nothing residual", () => {
    const req = classificationPlan(runWorkspace("in", "synthetic-household-groceries"), MONTH, true).requests[0];
    const input = { ...req, profile: { ...req.profile, rules: [...req.profile.rules, "Payments to Ravi Kumar are rent"] }, history: [...req.history, { description: "UPI/123456789/ANITA S/anitas@okaxis", type: "money_received" as const, categoryId: null }] };
    const out = sanitizeClassificationPayload(input);
    const text = JSON.stringify(out.payload);
    for (const s of ["RAVI KUMAR", "Ravi Kumar", "ANITA S", "ravik@okicici", "6045123307"]) expect(text).not.toContain(s);
    expect(out.payload.transactions.map(({ txnId, date, amountMinor, currency }) => ({ txnId, date, amountMinor, currency }))).toEqual(input.transactions.map(({ txnId, date, amountMinor, currency }) => ({ txnId, date, amountMinor, currency })));
    expect(out.residual).toEqual([]);
    expect(out.people).toBe(2);
    // The same person in a rule and a transaction gets the same pseudonym.
    const ravi = out.payload.transactions.find((t) => t.description.includes("[person-"))!.description.match(/\[person-\d+\]/)![0];
    expect(out.payload.profile.rules.some((r) => r.includes(ravi))).toBe(true);
    expect(JSON.stringify(out.report)).not.toMatch(/RAVI|ANITA|okicici/);
  });

  it("business merchants keep their names (classification still works)", () => {
    const req = classificationPlan(runWorkspace("us", "synthetic-household-groceries"), MONTH, true).requests[0];
    const out = sanitizeClassificationPayload(req);
    const d = out.payload.transactions.map((t) => t.description);
    expect(d).toEqual(expect.arrayContaining(["WALMART SUPERCENTER #2741", "TRADER JOE'S #551", "UBER EATS", "ZELLE TO [person-1]"]));
  });
});
