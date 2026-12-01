/**
 * Sanitisation and minimisation of model-bound payloads (Package B).
 *
 * Every text field that could reach a model is replaced by a sanitised copy: identifiers become typed
 * placeholders ([card], [iban], [account], [id], [email], [handle], [phone], [secret], [ref], [url],
 * [address]) and people become request-scoped pseudonyms ([person-1], [person-2], …). Within one request
 * the same person always gets the same pseudonym, so the model can still see that two payments went to
 * the same counterparty — but never who. The mapping stays on the device.
 *
 * The report lists what was masked per field (kinds and placeholders only, never the original text), so
 * the user can preview the exact payload before consenting to send it. `residualFindings` re-runs the
 * detectors on an already-sanitised payload: the server refuses any request where it finds something.
 */
import { detectSensitive, fold, type DetectOptions, type Finding, type FindingKind } from "./detect";

const PLACEHOLDER: Record<Exclude<FindingKind, "person_name">, string> = {
  card_number: "[card]",
  iban: "[iban]",
  account_number: "[account]",
  gov_id: "[id]",
  email: "[email]",
  payment_handle: "[handle]",
  phone: "[phone]",
  secret: "[secret]",
  reference: "[ref]",
  url: "[url]",
  address: "[address]",
};

/** Request-scoped pseudonyms for people. Keep one per payload; never persist or send the mapping. */
export class Pseudonyms {
  private readonly map = new Map<string, string>();
  person(name: string): string {
    const key = fold(name).replace(/\b(?:MR|MRS|MS|DR|SRI|SHRI|SMT|HERR|FRAU|SR|SRA)\b\.?/g, "").replace(/[^\p{L}\s]/gu, "").replace(/\s+/g, " ").trim();
    if (!this.map.has(key)) this.map.set(key, `[person-${this.map.size + 1}]`);
    return this.map.get(key)!;
  }
  get size() {
    return this.map.size;
  }
}

export interface FieldReport { field: string; masked: { kind: FindingKind; placeholder: string; confidence: Finding["confidence"]; rule: string }[] }

export function sanitizeText(text: string, pseudonyms: Pseudonyms, opts: DetectOptions = {}): { text: string; masked: FieldReport["masked"] } {
  const findings = detectSensitive(text, opts);
  let out = text;
  const masked: FieldReport["masked"] = [];
  for (const f of [...findings].sort((a, b) => b.start - a.start)) {
    const placeholder = f.kind === "person_name" ? pseudonyms.person(f.text) : PLACEHOLDER[f.kind];
    out = out.slice(0, f.start) + placeholder + out.slice(f.end);
    masked.unshift({ kind: f.kind, placeholder, confidence: f.confidence, rule: f.rule });
  }
  return { text: out.replace(/\s{2,}/g, " ").trim(), masked };
}

/** Findings that survive in already-sanitised text (placeholders ignored). Non-empty = refuse to send. */
export function residualFindings(text: string): Finding[] {
  return detectSensitive(text.replace(/\[[a-z]+(?:-\d+)?\]/g, (m) => " ".repeat(m.length)));
}

// ---------------------------------------------------------------------------
// Payload minimisation for classify_transactions (personal profiles)
// ---------------------------------------------------------------------------

export interface PersonalClassificationSource {
  profile: { baseCurrency: string; categories: { id: string; name: string; definition: string; parentId: string | null }[]; incomeSources: { id: string; name: string; kind: string }[]; rules: string[] };
  history: { description: string; type: string; categoryId: string | null }[];
  account: { kind: string; currency: string };
  transactions: { txnId: string; date: string; description: string; amountMinor: number; currency: string }[];
}

export interface SanitizedPayload<T> {
  payload: T;
  report: FieldReport[];
  /** Number of distinct people pseudonymised in this payload. */
  people: number;
  /** Residual findings after sanitisation (must be empty to send). */
  residual: { field: string; kind: FindingKind; rule: string }[];
}

/**
 * Sanitises every free-text field of a personal classification request: transaction descriptions,
 * history descriptions, written rules, category names/definitions and income-source names. Amounts,
 * dates, currencies, ids and enumerations are kept exactly (they are needed and contain no identity).
 */
export function sanitizeClassificationPayload<T extends PersonalClassificationSource>(input: T, opts: DetectOptions = {}): SanitizedPayload<T> {
  const ps = new Pseudonyms();
  const report: FieldReport[] = [];
  const clean = (field: string, value: string) => {
    const r = sanitizeText(value, ps, opts);
    if (r.masked.length) report.push({ field, masked: r.masked });
    return r.text;
  };
  const payload: T = {
    ...input,
    profile: {
      ...input.profile,
      categories: input.profile.categories.map((c) => ({ ...c, name: clean(`category ${c.id} name`, c.name), definition: clean(`category ${c.id} definition`, c.definition) })),
      incomeSources: input.profile.incomeSources.map((x) => ({ ...x, name: clean(`income source ${x.id}`, x.name) })),
      rules: input.profile.rules.map((r, n) => clean(`rule ${n}`, r)),
    },
    history: input.history.map((h, n) => ({ ...h, description: clean(`history ${n}`, h.description) })),
    transactions: input.transactions.map((t) => ({ ...t, description: clean(`transaction ${t.txnId}`, t.description) })),
  };
  const residual: SanitizedPayload<T>["residual"] = [];
  const check = (field: string, value: string) => residualFindings(value).forEach((f) => residual.push({ field, kind: f.kind, rule: f.rule }));
  payload.transactions.forEach((t) => check(`transaction ${t.txnId}`, t.description));
  payload.history.forEach((h, n) => check(`history ${n}`, h.description));
  payload.profile.rules.forEach((r, n) => check(`rule ${n}`, r));
  return { payload, report, people: ps.size, residual };
}
