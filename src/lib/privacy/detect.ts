/**
 * Local detection of personal and sensitive information in statement text (Package B).
 *
 * Pure and deterministic: no network, no model. It runs in the browser BEFORE anything leaves the device,
 * and again on the server as a second line of defence (a payload with a residual finding is refused).
 *
 * Detected:
 *  - identifiers, validated by their own check digits where they have one: payment cards (Luhn), IBANs
 *    (mod 97), Aadhaar (Verhoeff), Spanish DNI/NIE (check letter); also PAN, SSN, UK NI numbers, masked
 *    account suffixes, long reference/account numbers, e-mail addresses, payment handles (UPI VPAs),
 *    phone numbers, secrets (OTP/PIN/CVV/passwords), URLs and street addresses;
 *  - personal names, multilingually: counterparties after payment-rail phrases in many languages
 *    (Zelle, Bizum, PIX, SEPA "Überweisung an", "virement à", UPI payee fields, …), name patterns from
 *    given-name and surname lexicons and initials, names in non-Latin scripts after transfer keywords
 *    (Japanese, Chinese, Korean, Cyrillic, Arabic, Devanagari), and names the profile owner told MoneyBhai
 *    about (always masked).
 *
 * Policy: when in doubt on a payment rail, mask (privacy first). Outside a rail, a business word or a
 * possessive brand ("… JOE'S") keeps the text. False positives are safe but cost classification
 * quality; a per-profile list of confirmed business names (local, user-confirmed) reduces them.
 */
import { BUSINESS_WORDS, GIVEN_NAMES, HONORIFICS, NON_LATIN_RAILS, PURPOSE_WORDS, RAIL_PHRASES, SURNAMES } from "./lexicon";

export type FindingKind = "person_name" | "card_number" | "iban" | "account_number" | "gov_id" | "email" | "payment_handle" | "phone" | "secret" | "reference" | "url" | "address";

export interface Finding {
  kind: FindingKind;
  start: number;
  end: number;
  /** The detected text — LOCAL ONLY (never sent, never logged). */
  text: string;
  /** "certain": validated or unambiguous; "likely": masked by policy (privacy first). */
  confidence: "certain" | "likely";
  rule: string;
}

export interface DetectOptions {
  /** Names the profile owner provided (own name, household, contacts): always masked, any case or accents. */
  knownNames?: readonly string[];
  /** Business names the owner confirmed are not people (local, per profile). */
  businessNames?: readonly string[];
}

/** Accent-folded upper case, length-preserving per character where possible. */
export const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[ßẞ]/g, "SS").toUpperCase();

// ---------------------------------------------------------------------------
// Check-digit validators
// ---------------------------------------------------------------------------

export function luhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return digits.length >= 12 && sum % 10 === 0;
}

export function ibanValid(raw: string): boolean {
  const s = raw.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  const moved = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rem = 0;
  for (const ch of moved) rem = (rem * 10 + Number(ch)) % 97;
  return rem === 1;
}

const VERHOEFF_D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const VERHOEFF_P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
export function verhoeffValid(digits: string): boolean {
  let c = 0;
  const rev = digits.split("").reverse().map(Number);
  for (let i = 0; i < rev.length; i++) c = VERHOEFF_D[c][VERHOEFF_P[i % 8][rev[i]]];
  return c === 0;
}

export function spanishIdValid(raw: string): boolean {
  const s = raw.toUpperCase();
  const m = /^([XYZ]?)(\d{7,8})([A-Z])$/.exec(s);
  if (!m) return false;
  const num = Number(`${{ X: "0", Y: "1", Z: "2" }[m[1] as "X" | "Y" | "Z"] ?? ""}${m[2]}`);
  return "TRWAGMYFPDXBNJZSQVHLCKE"[num % 23] === m[3];
}

// ---------------------------------------------------------------------------
// Identifiers
// ---------------------------------------------------------------------------

interface Rule { kind: FindingKind; rule: string; re: RegExp; accept?: (m: RegExpExecArray) => "certain" | "likely" | false; group?: number }

const DATE_LIKE = /^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})$/;

const IDENTIFIER_RULES: Rule[] = [
  { kind: "url", rule: "url", re: /\b(?:https?:\/\/|www\.)[^\s]+/gi },
  { kind: "email", rule: "email", re: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi },
  { kind: "payment_handle", rule: "payment handle (UPI VPA, @handle)", re: /\b[\w.-]{2,}@[A-Za-z][\w-]{1,}\b/g },
  { kind: "secret", rule: "secret code", re: /\b(?:OTP|PIN|CVV2?|CVC|PASSCODE|PASSWORD|PASSWORT|PWD|CONTRASENA|CONTRASEÑA|MOT DE PASSE|SECURITY CODE)\b\s*(?:IS|:|#|=|-)?\s*([A-Z0-9*]{3,12})/gi, group: 1 },
  { kind: "gov_id", rule: "Indian PAN", re: /\b[A-Z]{3}[ABCFGHLJPT][A-Z]\d{4}[A-Z]\b/g },
  { kind: "gov_id", rule: "US SSN", re: /\b\d{3}-\d{2}-\d{4}\b/g },
  { kind: "gov_id", rule: "UK National Insurance number", re: /\b(?!BG|GB|NK|KN|TN|NT|ZZ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/g },
  { kind: "gov_id", rule: "Spanish DNI/NIE (check letter)", re: /\b[XYZ]?\d{7,8}[A-Z]\b/g, accept: (m) => (spanishIdValid(m[0]) ? "certain" : false) },
  { kind: "gov_id", rule: "Aadhaar (Verhoeff)", re: /\b\d{4}\s?\d{4}\s?\d{4}\b/g, accept: (m) => (verhoeffValid(m[0].replace(/\s/g, "")) ? "certain" : false) },
  { kind: "card_number", rule: "payment card (Luhn)", re: /\b\d(?:[ -]?\d){12,18}\b/g, accept: (m) => (luhnValid(m[0].replace(/\D/g, "")) ? "certain" : false) },
  { kind: "phone", rule: "phone number", re: /(?:\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,4})|\b(?:TEL|PHONE|PH|MOB|MOBILE|TLF|TELEFONO|TELEFON)\.?\s*[:#]?\s*\+?\d[\d\s.-]{6,14}\d/gi },
  { kind: "account_number", rule: "masked account suffix", re: /\b(?:ending(?:\s+in)?|a\/c(?:\s*no\.?)?|acct\.?(?:\s*no\.?)?|account\s*(?:no\.?|number)|konto(?:nummer)?|cuenta|compte)\s*[:#]?\s*[Xx*]*\d{3,}\b|(?:\.{2,}|…|[Xx*#]{2,})\s?\d{2,6}\b/gi },
  { kind: "address", rule: "street address", re: /\b\d{1,5}[A-Z]?,?\s+(?:[\p{L}'-]+\s){0,3}(?:STREET|ST|ROAD|RD|AVENUE|AVE|LANE|LN|DRIVE|DR|BOULEVARD|BLVD|COURT|CT|PLACE|PL|STRASSE|STRAßE|STR|CALLE|AVENIDA|AVDA|RUE|VIA|VIALE|PLAZA|PLATZ|WEG|GASSE|NAGAR|MARG)\b\.?/giu },
  { kind: "reference", rule: "reference with digits", re: /\b(?=[A-Za-z0-9]*\d{5})(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{6,}\b/g },
  { kind: "reference", rule: "long mixed reference", re: /\b(?=(?:[A-Za-z]*\d){4})(?=(?:\d*[A-Za-z]){2})[A-Za-z0-9]{10,}\b/g },
  { kind: "account_number", rule: "long number", re: /(?<![\d.,])\d[\d -]{3,}\d(?![\d.,]*\d)/g, accept: (m) => (m[0].replace(/\D/g, "").length >= 5 && !DATE_LIKE.test(m[0].trim()) ? "certain" : false) },
];

/** IBANs: the longest space-separated prefix that passes mod 97 (so a following word is never swallowed). */
function detectIbans(text: string): Finding[] {
  const out: Finding[] = [];
  for (const m of text.matchAll(/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){10,30}\b/g)) {
    let candidate = m[0];
    while (candidate && !ibanValid(candidate) && candidate.includes(" ")) candidate = candidate.slice(0, candidate.lastIndexOf(" "));
    const valid = ibanValid(candidate);
    if (!valid && m[0].includes(" ")) candidate = m[0].split(" ")[0].length >= 15 ? m[0].split(" ")[0] : m[0];
    out.push({ kind: "iban", start: m.index!, end: m.index! + candidate.length, text: candidate, confidence: valid ? "certain" : "likely", rule: "IBAN (mod 97)" });
  }
  return out;
}

function detectIdentifiers(text: string): Finding[] {
  const out: Finding[] = [...detectIbans(text)];
  for (const r of IDENTIFIER_RULES) {
    r.re.lastIndex = 0;
    for (let m = r.re.exec(text); m; m = r.re.exec(text)) {
      const conf = r.accept ? r.accept(m) : "certain";
      if (!conf) continue;
      const g = r.group ? m[r.group] : m[0];
      if (!g) continue;
      const start = r.group ? m.index + m[0].lastIndexOf(g) : m.index;
      out.push({ kind: r.kind, start, end: start + g.length, text: g, confidence: conf, rule: r.rule });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

interface Token { text: string; norm: string; start: number; end: number; kind: "word" | "initial" | "number" | "placeholder" | "possessive" }

const TOKEN_RE = /\[[a-z]+(?:-\d+)?\]|[\p{L}\p{M}][\p{L}\p{M}.'’-]*|\d+/gu;
function tokenize(segment: string, offset: number): Token[] {
  const out: Token[] = [];
  for (const m of segment.matchAll(TOKEN_RE)) {
    const raw = m[0];
    const start = offset + m.index!;
    if (raw.startsWith("[")) { out.push({ text: raw, norm: "", start, end: start + raw.length, kind: "placeholder" }); continue; }
    if (/^\d+$/.test(raw)) { out.push({ text: raw, norm: raw, start, end: start + raw.length, kind: "number" }); continue; }
    const possessive = /['’]S$/i.test(raw);
    const core = raw.replace(/['’]S$/i, "").replace(/[.'’-]+$/, "");
    const norm = fold(core).replace(/[^A-Z\p{L}-]/gu, "");
    const kind = possessive ? "possessive" : /^\p{L}$/u.test(core) ? "initial" : "word";
    out.push({ text: raw, norm, start, end: start + raw.length - (raw.length - raw.replace(/[.]+$/, "").length), kind });
  }
  return out;
}

const isBusiness = (t: Token) => t.kind === "possessive" || BUSINESS_WORDS.has(t.norm) || BUSINESS_WORDS.has(t.norm.replace(/S$/, ""));
const isNameish = (t: Token) => (t.kind === "word" || t.kind === "initial") && !isBusiness(t) && !PURPOSE_WORDS.has(t.norm) && /^\p{L}/u.test(t.norm) && t.norm.length <= 20;
const isGiven = (t: Token) => t.kind === "word" && GIVEN_NAMES.has(t.norm);
const isSurname = (t: Token) => t.kind === "word" && SURNAMES.has(t.norm) && t.norm.length >= 3;

/** Segments: statement fields are separated by "/", "|", "*", "#", ";" or " - ". */
function segments(text: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  let last = 0;
  for (const m of text.matchAll(/[/|*#;\\]|\s-\s/g)) {
    out.push({ text: text.slice(last, m.index!), start: last });
    last = m.index! + m[0].length;
  }
  out.push({ text: text.slice(last), start: last });
  return out.filter((s) => s.text.trim());
}

function nameFinding(tokens: Token[], i: number, j: number, rule: string, confidence: Finding["confidence"], text: string, minStart = 0): Finding {
  // Include a preceding honorific or particle ("MR", "SRI", "VON") in the masked span — never the rail phrase itself.
  while (i > 0 && tokens[i - 1].start >= minStart && tokens[i - 1].kind !== "placeholder" && HONORIFICS.has(tokens[i - 1].norm)) i--;
  const start = tokens[i].start;
  const end = tokens[j].end;
  return { kind: "person_name", start, end, text: text.slice(start, end), confidence, rule };
}

function detectNames(text: string, opts: DetectOptions): Finding[] {
  const out: Finding[] = [];
  const folded = fold(text);
  const businessNames = (opts.businessNames ?? []).map(fold).filter((b) => b.length >= 3);
  const confirmedBusiness = (start: number, end: number) => businessNames.some((b) => fold(text.slice(start, end)).includes(b) || b.includes(fold(text.slice(start, end)).trim()));

  // 1. Names the owner provided: always masked (full name, then each part of 3+ letters).
  for (const name of opts.knownNames ?? []) {
    const parts = [fold(name).trim(), ...fold(name).split(/\s+/).filter((p) => p.length >= 3)];
    for (const p of [...new Set(parts)].filter(Boolean)) {
      const re = new RegExp(`(?<![\\p{L}])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}])`, "gu");
      for (const m of folded.matchAll(re)) out.push({ kind: "person_name", start: m.index!, end: m.index! + p.length, text: text.slice(m.index!, m.index! + p.length), confidence: "certain", rule: "name provided by the profile owner" });
    }
  }

  // 2. Non-Latin scripts after a transfer keyword.
  for (const { keyword, script } of NON_LATIN_RAILS) {
    if (!keyword.test(text)) continue;
    const withoutKeyword = text.replace(new RegExp(keyword.source, "gu"), (k) => " ".repeat(k.length));
    for (const m of withoutKeyword.matchAll(script)) {
      if (!m[0].trim()) continue;
      out.push({ kind: "person_name", start: m.index!, end: m.index! + m[0].length, text: m[0], confidence: "likely", rule: "name after a transfer keyword (non-Latin script)" });
    }
  }

  const upiLike = /^(?:UPI|IMPS|NEFT|RTGS|MMT)\b/.test(folded.trim());
  for (const [segIndex, seg] of segments(text).entries()) {
    const tokens = tokenize(seg.text, seg.start);
    if (!tokens.length) continue;
    const segFolded = fold(seg.text);

    // 3. Payment rails (Latin script): the counterparty after the phrase (longest phrase wins at a position).
    const rails: { start: number; end: number; phrase: string }[] = [];
    for (const phrase of RAIL_PHRASES) {
      const re = new RegExp(`(?<![A-Z])${phrase.replace(/[-]/g, "[- ]?").replace(/ /g, "\\s+")}(?![A-Z])`, "g");
      for (const m of segFolded.matchAll(re)) rails.push({ start: m.index!, end: m.index! + m[0].length, phrase });
    }
    rails.sort((a, b) => a.start - b.start || b.end - a.end);
    const chosen = rails.filter((r, n) => !rails.slice(0, n).some((o) => r.start < o.end && r.end <= o.end && o !== r && (o.end - o.start) >= (r.end - r.start)));
    for (const { end: railEnd, phrase } of chosen) {
      const after = seg.start + railEnd;
      const cand: number[] = [];
      for (let k = tokens.findIndex((t) => t.start >= after); k >= 0 && k < tokens.length && cand.length < 4; k++) {
        const t = tokens[k];
        if (t.kind === "number" || t.kind === "placeholder" || PURPOSE_WORDS.has(t.norm)) break;
        if (isBusiness(t)) { cand.length = 0; break; }
        if (!isNameish(t)) break;
        cand.push(k);
      }
      if (!cand.length) continue;
      const span = cand.map((k) => tokens[k]);
      if (confirmedBusiness(span[0].start, span[span.length - 1].end)) continue;
      const lexical = span.some((t) => isGiven(t) || isSurname(t)) || span.some((t) => t.kind === "initial");
      out.push(nameFinding(tokens, cand[0], cand[cand.length - 1], `name after the payment phrase “${phrase.toLowerCase()}”`, lexical ? "certain" : "likely", text, after));
    }

    // 4. UPI / IMPS payee field (UPI/<ref>/<payee>/<handle>): a 2–4 word payee without business words is a person.
    if (upiLike && segIndex === 2) {
      const words = tokens.filter((t) => t.kind === "word" || t.kind === "initial");
      const anyBusiness = tokens.some(isBusiness);
      const lexical = words.some((t) => isGiven(t) || isSurname(t));
      if (!anyBusiness && words.length && (lexical || (words.length >= 2 && words.length <= 4)) && !confirmedBusiness(words[0].start, words[words.length - 1].end)) {
        out.push(nameFinding(tokens, tokens.indexOf(words[0]), tokens.indexOf(words[words.length - 1]), "UPI payee field", lexical ? "certain" : "likely", text));
      }
    }

    // 5. Lexicon patterns anywhere (a business word right before or up to two words after the name keeps it: "BOULANGERIE PAUL", "… MEDICALS").
    const businessNear = (i: number, j: number) => tokens.slice(Math.max(0, i - 1), j + 3).some(isBusiness);
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      const next = tokens[i + 1];
      const next2 = tokens[i + 2];
      let end = -1;
      let rule = "";
      if (isGiven(t) && next && isNameish(next)) { end = next2 && (isSurname(next2) || next2.kind === "initial") ? i + 2 : i + 1; rule = "given name followed by a name"; }
      else if (t.kind === "initial" && next && isSurname(next)) { end = i + 1; rule = "initial and surname"; }
      else if (isSurname(t) && next && next.kind === "initial" && (!next2 || !isNameish(next2))) { end = i + 1; rule = "surname and initial"; }
      else if (isSurname(t) && next && isGiven(next)) { end = i + 1; rule = "surname and given name"; }
      else if (isGiven(t) && tokens.filter((x) => x.kind === "word").length <= 2 && !next) { end = i; rule = "given name standing alone"; }
      if (end < 0) continue;
      if (businessNear(i, end) || confirmedBusiness(t.start, tokens[end].end)) continue;
      out.push(nameFinding(tokens, i, end, rule, "certain", text));
      i = end;
    }
  }
  return out;
}

/** All findings, merged: overlapping findings are combined (identifiers take precedence over names). */
export function detectSensitive(text: string, opts: DetectOptions = {}): Finding[] {
  const all = [...detectIdentifiers(text), ...detectNames(text, opts)].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Finding[] = [];
  for (const f of all) {
    const last = merged[merged.length - 1];
    if (last && f.start < last.end) {
      if (f.end > last.end) merged[merged.length - 1] = { ...last, end: f.end, text: text.slice(last.start, f.end) };
      continue;
    }
    merged.push(f);
  }
  return merged;
}
