/**
 * Housing amounts: the user's final personal amount for each housing expense
 * (their own list — never hardcoded), reconciled against the month's records.
 *
 * Four things are kept apart:
 *   - the amounts recorded in statements (the bill or payment as it left the account);
 *   - existing manual entries (payments on no statement);
 *   - the final personal amounts the user confirmed for this month;
 *   - the adjustment between them (recorded − counted), so nothing is counted twice.
 *
 * A confirmed amount is applied only to the transaction(s) the user links it to.
 * Every other housing transaction of the month is still asked about. Nothing is
 * carried over from another month, and no amount is ever invented: a confirmed
 * amount with no payment on record becomes a manual entry only when the user
 * adds one, with its account and date.
 */
import { monthKey } from "@/lib/dates";
import { buildTxnViews, type TxnView } from "@/lib/finance/reconcile";
import type { MonthKey } from "@/lib/finance/types";
import { isCurrencyCode, money, parseDecimalAmount, toDecimalString } from "@/lib/money";
import { applyDecisions } from "./decisions";
import { recordClarifications } from "./review";
import { decisionInput, type DecisionInput } from "./schemas";
import type { HousingItem, Workspace } from "./types";
import { SkillError, amountToMinor, reportingCategory, session } from "./workspace";

export const HOUSING_QUESTION_ID = "mandatory:housing";

// ---------------------------------------------------------------------------
// Reading the user's own words (only what can be read reliably)
// ---------------------------------------------------------------------------

export interface HousingTextReading {
  /** Amounts read as "<name> <amount>" pairs, with the configured name when it matches. */
  items: { name: string; amount: string; text: string }[];
  /** A "Total …" figure, if the text states one. */
  statedTotal: string | null;
  /** Sum of the items, as a decimal string. */
  total: string;
  /** Parts of the text that were not read as an amount (shown, never guessed). */
  unread: string[];
  /** Problems the user must look at (e.g. the stated total differs from the items). */
  warnings: string[];
}

const SEGMENT = /^(?<head>.*?)\s*[$€£₹¥]?\s*(?<amount>\d[\d,]*(?:\.\d+)?)\s*(?<tail>[A-Za-z]{3})?\.?$/;
const TOTAL = /^(total|sum|overall|altogether|in total)$/i;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The configured name a free-text name refers to: an exact (case-insensitive) match, or one containing the other. */
export function matchHousingName(name: string, names: readonly string[]): string | null {
  const n = norm(name);
  if (!n) return null;
  const exact = names.find((x) => norm(x) === n);
  if (exact) return exact;
  const partial = names.filter((x) => norm(x).length >= 3 && (n.includes(norm(x)) || norm(x).includes(n)));
  return partial.length === 1 ? partial[0] : null;
}

/**
 * Reads amounts such as "Rent: USD 1022.00, Electricity 58, WiFi $25 and Renters insurance 8.25 (total 1113.25)".
 * The result is only a proposal shown in structured, editable fields; nothing is saved from it directly.
 */
export function readHousingText(text: string, names: readonly string[], currency: string): HousingTextReading {
  const items: HousingTextReading["items"] = [];
  const unread: string[] = [];
  const warnings: string[] = [];
  let statedTotal: string | null = null;
  const parts = text
    .replace(/[()]/g, ",")
    .split(/[,;\n]|\s+and\s+|\s+&\s+|\s+\+\s+/i)
    .map((p) => p.trim().replace(/^(my|our)\s+/i, ""))
    .filter(Boolean);
  for (const part of parts) {
    const m = SEGMENT.exec(part);
    // "Rent: USD 1022" / "Rent 1022 USD": a currency code next to the amount is read as such, never as part of the name.
    let head = (m?.groups?.head ?? "").trim().replace(/[\s:=–—-]+$/, "");
    let code = (m?.groups?.tail ?? "").toUpperCase();
    const last = /(?:^|[\s:=–—-])([A-Z]{3})$/.exec(head);
    if (last && isCurrencyCode(last[1]) && head.length > 3) {
      code = code || last[1];
      head = head.slice(0, -3).trim().replace(/[\s:=–—-]+$/, "");
    }
    if (code && !isCurrencyCode(code)) code = "";
    const rawName = head;
    if (!m || (code && code !== currency.toUpperCase())) {
      unread.push(part);
      if (m && code) warnings.push(`“${part}” is in ${code}, not ${currency}: enter the ${currency} amount you paid.`);
      continue;
    }
    const parsed = parseDecimalAmount(m.groups!.amount.replace(/,/g, ""), currency);
    if (!parsed.ok || parsed.amountMinor < 0) {
      unread.push(part);
      warnings.push(`“${part}”: ${parsed.ok ? "the amount must be positive" : parsed.error}`);
      continue;
    }
    const amount = toDecimalString(money(parsed.amountMinor, currency));
    if (TOTAL.test(rawName)) {
      statedTotal = amount;
      continue;
    }
    if (!rawName) {
      unread.push(part);
      continue;
    }
    const name = matchHousingName(rawName, names) ?? rawName.replace(/\s+/g, " ");
    if (items.some((i) => norm(i.name) === norm(name))) warnings.push(`${name} is mentioned more than once; check its amount.`);
    items.push({ name, amount, text: part });
  }
  const totalMinor = items.reduce((a, i) => a + amountToMinor(i.amount, currency), 0);
  const total = toDecimalString(money(totalMinor, currency));
  if (statedTotal !== null && statedTotal !== total) warnings.push(`The total you wrote (${statedTotal}) is not the sum of the amounts (${total}). Check the amounts below.`);
  return { items, statedTotal, total, unread, warnings };
}

// ---------------------------------------------------------------------------
// The month's housing reconciliation (a pure view over the engine's figures)
// ---------------------------------------------------------------------------

export interface HousingTxn {
  txnId: string;
  date: string;
  description: string;
  account: string;
  origin: "statement" | "manual";
  /** The amount recorded (paid out), in base currency. */
  recordedMinor: number;
  /** What the engine counts as expenditure for it now. */
  countedMinor: number;
  housingShareMinor: number | null;
  category: string | null;
  /** In the Rent category or one of its subcategories. */
  housingCategory: boolean;
}

export interface HousingItemView {
  name: string;
  confirmedMinor: number;
  links: (HousingTxn & { shareMinor: number })[];
  linkedMinor: number;
  status: "applied" | "needs_transaction" | "not_applied" | "mismatch";
  message: string;
}

export interface HousingModel {
  applies: boolean;
  answered: boolean;
  /** The answer has per-expense amounts (otherwise only a legacy total). */
  structured: boolean;
  names: string[];
  items: HousingItemView[];
  /** Housing-category transactions not linked to a confirmed amount. */
  unmatched: HousingTxn[];
  /** Outflows of the month a confirmed amount can be linked to (housing ones first). */
  candidates: HousingTxn[];
  confirmedTotalMinor: number | null;
  /** Housing counted as expenditure: the Rent category (incl. subcategories) plus linked transactions in other categories. */
  countedTotalMinor: number;
  recordedStatementMinor: number;
  recordedManualMinor: number;
  /** Recorded − counted for the housing transactions: the part not counted as your expenditure. */
  adjustmentMinor: number;
  ok: boolean;
}

/** Category for a housing transaction the user links: a Rent subcategory with the expense's own name, else Rent. */
export function housingCategoryFor(ws: Workspace, name: string): string {
  const subs = ws.engine.categories.filter((c) => !c.archived && c.id !== "rent" && reportingCategory(ws, c.id) === "rent");
  return subs.find((c) => norm(c.name) === norm(name))?.id ?? "rent";
}

export function housingModel(ws: Workspace, month: MonthKey, views: readonly TxnView[] = buildTxnViews(ws.engine)): HousingModel {
  const engine = ws.engine;
  const cur = engine.profile.baseCurrency;
  const s = ws.months[month];
  const q = s?.clarifications.find((c) => c.id === HOUSING_QUESTION_ID);
  const stored = q?.housingItems ?? null;
  const accounts = new Map(engine.accounts.map((a) => [a.id, a.alias]));
  const catName = (id: string | null) => (id ? (engine.categories.find((c) => c.id === id)?.name ?? id) : null);
  const monthViews = views.filter((v) => v.month === month);
  const isHousingCat = (v: TxnView) => !!v.classification.categoryId && reportingCategory(ws, v.classification.categoryId) === "rent";
  const toTxn = (v: TxnView): HousingTxn => ({
    txnId: v.txn.id,
    date: v.txn.txnDate,
    description: v.txn.description,
    account: accounts.get(v.txn.accountId) ?? v.txn.accountId,
    origin: v.txn.origin === "manual" ? "manual" : "statement",
    recordedMinor: v.baseAmountMinor === null ? Math.abs(v.txn.amountMinor) : Math.abs(v.baseAmountMinor),
    countedMinor: v.contribution.expenseMinor,
    housingShareMinor: v.housingShareMinor,
    category: catName(v.classification.categoryId),
    housingCategory: isHousingCat(v),
  });
  const linked = new Set((stored ?? []).flatMap((i) => i.links.map((l) => l.txnId)));
  const active = (v: TxnView) => !v.excludedAsDuplicate && v.effectiveType !== "excluded";
  const housingViews = monthViews.filter((v) => active(v) && v.txn.amountMinor < 0 && isHousingCat(v) && (v.effectiveType === "personal_expense" || v.effectiveType === "shared_expense"));
  const counted = monthViews.filter((v) => active(v) && v.contribution.expenseMinor !== 0 && ((v.contribution.categoryId && reportingCategory(ws, v.contribution.categoryId) === "rent") || linked.has(v.txn.id)));
  const countedTotalMinor = counted.reduce((a, v) => a + v.contribution.expenseMinor, 0);
  const housingSet = new Map<string, TxnView>();
  for (const v of [...housingViews, ...monthViews.filter((v) => linked.has(v.txn.id))]) housingSet.set(v.txn.id, v);
  const recorded = [...housingSet.values()].filter(active);
  const recordedStatementMinor = recorded.filter((v) => v.txn.origin !== "manual").reduce((a, v) => a + toTxn(v).recordedMinor, 0);
  const recordedManualMinor = recorded.filter((v) => v.txn.origin === "manual").reduce((a, v) => a + toTxn(v).recordedMinor, 0);
  const countedOfRecorded = recorded.reduce((a, v) => a + v.contribution.expenseMinor, 0);

  const items: HousingItemView[] = (stored ?? []).map((item) => {
    const links = item.links.map((l) => {
      const v = monthViews.find((x) => x.txn.id === l.txnId);
      return v ? { ...toTxn(v), shareMinor: l.shareMinor } : { txnId: l.txnId, date: "", description: "(transaction no longer in this month)", account: "", origin: "statement" as const, recordedMinor: 0, countedMinor: 0, housingShareMinor: null, category: null, housingCategory: false, shareMinor: l.shareMinor };
    });
    const linkedMinor = links.reduce((a, l) => a + l.shareMinor, 0);
    const m = (x: number) => `${toDecimalString(money(x, cur))} ${cur}`;
    let status: HousingItemView["status"] = "applied";
    let message = item.amountMinor === 0 ? "Nothing to count this month." : `Counted at ${m(item.amountMinor)}.`;
    const wrong = links.find((l) => l.countedMinor !== l.shareMinor || l.housingShareMinor !== l.shareMinor);
    if (!links.length && item.amountMinor > 0) {
      status = "needs_transaction";
      message = `No payment is linked to your ${m(item.amountMinor)}. Link the payment from your statements, or add it as a manual entry.`;
    } else if (linkedMinor !== item.amountMinor) {
      status = "mismatch";
      message = `The linked payments are counted at ${m(linkedMinor)}, but you confirmed ${m(item.amountMinor)}.`;
    } else if (wrong) {
      status = "not_applied";
      message = `“${wrong.description}” is counted at ${m(wrong.countedMinor)}, not your ${m(wrong.shareMinor)} — apply the housing amounts again, or check its classification.`;
    }
    return { name: item.name, confirmedMinor: item.amountMinor, links, linkedMinor, status, message };
  });

  const unmatched = housingViews.filter((v) => !linked.has(v.txn.id)).map(toTxn);
  const used = new Set([...linked]);
  const candidates = monthViews
    .filter((v) => active(v) && v.txn.amountMinor < 0 && !v.sharedExpense && (v.baseAmountMinor !== null || v.txn.currency === cur))
    .map(toTxn)
    .sort((a, b) => Number(b.housingCategory) - Number(a.housingCategory) || a.date.localeCompare(b.date));
  void used;
  const confirmedTotalMinor = q?.finalPersonalHousingMinor ?? null;
  const structured = !!stored;
  const ok = !!q?.answer && confirmedTotalMinor !== null && countedTotalMinor === confirmedTotalMinor && items.every((i) => i.status === "applied") && (!structured || unmatched.every((u) => u.countedMinor === 0));
  return {
    applies: true,
    answered: !!q?.answer,
    structured,
    names: [...new Set([...(ws.housingExpenses ?? []), ...(stored ?? []).map((i) => i.name)])],
    items,
    unmatched,
    candidates,
    confirmedTotalMinor,
    countedTotalMinor,
    recordedStatementMinor,
    recordedManualMinor,
    adjustmentMinor: recordedStatementMinor + recordedManualMinor - countedOfRecorded,
    ok,
  };
}

// ---------------------------------------------------------------------------
// Applying the user's housing amounts (through the audited decisions)
// ---------------------------------------------------------------------------

export interface HousingLinkInput {
  /** An existing transaction of the month (from a statement, or a manual entry). */
  txnId?: string;
  /** Or a new manual entry for a payment on no statement — only when the user asks for it, with its account and date. */
  manual?: { accountId: string; date: string; description?: string; notDuplicateConfirmed?: boolean };
  /** Personal amount counted for this payment (decimal string). */
  amount: string;
}

export interface HousingAnswerInput {
  /** The user's answer in their own words (kept verbatim). */
  answer: string;
  items: { name: string; amount: string; links: HousingLinkInput[] }[];
  userStatement: string;
}

/**
 * Records the housing answer (each expense's final personal amount) and applies it: each linked payment
 * counts at the user's amount (a housing share), a payment that was not yet an expense is classified as the
 * housing expense the user linked it to, and a payment no longer linked counts in full again (and is asked
 * about again). It can be called again at any time before approval to edit the answer.
 * All or nothing: if any part is refused, nothing changes.
 */
export function applyHousingAnswer(ws0: Workspace, month: MonthKey, input: HousingAnswerInput, now: Date = new Date()): Workspace {
  const cur = ws0.engine.profile.baseCurrency;
  const s = session(ws0, month);
  if (!s.sourceGate) throw new SkillError("First confirm your sources; the month-end questions are answered after that.");
  if (!input.answer.trim()) throw new SkillError("Give your answer in your own words.");
  const names = new Set<string>();
  for (const item of input.items) {
    const key = norm(item.name);
    if (!key) throw new SkillError("Every housing expense needs a name.");
    if (names.has(key)) throw new SkillError(`${item.name} is listed twice.`);
    names.add(key);
  }
  const statement = input.userStatement;
  const d = (x: Record<string, unknown>): DecisionInput => decisionInput.parse({ userStatement: statement, ...x });
  let ws = ws0;
  const views0 = buildTxnViews(ws.engine);
  const viewOf = (id: string, views: readonly TxnView[]) => views.find((v) => v.txn.id === id);
  const previous = s.clarifications.find((c) => c.id === HOUSING_QUESTION_ID)?.housingItems ?? [];

  // 1. New manual entries the user asked for.
  const resolved: { name: string; amountMinor: number; links: { txnId: string; shareMinor: number; reclassified?: boolean; createdManual?: boolean }[] }[] = [];
  for (const item of input.items) {
    const amountMinor = amountToMinor(item.amount, cur);
    const links: (typeof resolved)[number]["links"] = [];
    for (const l of item.links) {
      const shareMinor = amountToMinor(l.amount, cur);
      if (l.manual) {
        if (monthKey(l.manual.date) !== month) throw new SkillError(`The manual entry for ${item.name} must be dated in ${month}.`);
        ws = applyDecisions(ws, [d({ kind: "manual_entry", accountId: l.manual.accountId, date: l.manual.date, description: l.manual.description?.trim() || item.name, direction: "money_out", amount: l.amount, currency: cur, classification: { type: "personal_expense", categoryId: housingCategoryFor(ws, item.name), incomeSourceId: null }, evidence: `Your final personal ${item.name} amount for ${month} (housing question)`, note: null, notDuplicateConfirmed: !!l.manual.notDuplicateConfirmed })], now).ws;
        links.push({ txnId: ws.engine.transactions.at(-1)!.id, shareMinor, createdManual: true });
      } else if (l.txnId) {
        links.push({ txnId: l.txnId, shareMinor });
      } else throw new SkillError(`Choose the payment for ${item.name}, or add it as a manual entry.`);
    }
    if (links.length && links.reduce((a, l) => a + l.shareMinor, 0) !== amountMinor) {
      throw new SkillError(`${item.name}: the amounts for the linked payments add up to ${toDecimalString(money(links.reduce((a, l) => a + l.shareMinor, 0), cur))}, not your ${toDecimalString(money(amountMinor, cur))}.`);
    }
    resolved.push({ name: item.name.trim(), amountMinor, links });
  }
  const linkIds = resolved.flatMap((i) => i.links.map((l) => l.txnId));
  const dup = linkIds.find((id, i) => linkIds.indexOf(id) !== i);
  if (dup) throw new SkillError(`“${viewOf(dup, buildTxnViews(ws.engine))?.txn.description ?? dup}” is linked to two housing expenses. Each payment can count once.`);

  // 2. Payments no longer linked count in full again (their housing question is asked again).
  const decisions: DecisionInput[] = [];
  for (const old of previous) {
    for (const l of old.links) {
      if (linkIds.includes(l.txnId)) continue;
      const v = viewOf(l.txnId, views0);
      if (!v) continue;
      if (v.housingShareMinor !== null) decisions.push(d({ kind: "remove_housing_share", txnId: l.txnId }));
      if (l.reclassified && ws.engine.corrections[l.txnId]) decisions.push(d({ kind: "clear_correction", txnId: l.txnId }));
    }
  }
  if (decisions.length) ws = applyDecisions(ws, decisions, now).ws;

  // 3. Each linked payment: a housing expense, counted at the user's amount.
  const views = buildTxnViews(ws.engine);
  const apply: DecisionInput[] = [];
  for (const item of resolved) {
    for (const l of item.links) {
      const v = viewOf(l.txnId, views);
      if (!v || v.month !== month) throw new SkillError(`A linked payment for ${item.name} is not in ${month}.`);
      if (v.txn.amountMinor >= 0) throw new SkillError(`“${v.txn.description}” is money coming in; only a payment can count as housing.`);
      if (v.sharedExpense) throw new SkillError(`“${v.txn.description}” has a shared-expense split; remove the split first, then link it with your personal amount.`);
      if (v.excludedAsDuplicate || v.effectiveType === "excluded") throw new SkillError(`“${v.txn.description}” is excluded; undo the exclusion first.`);
      const wasPrevious = previous.flatMap((p) => p.links).find((p) => p.txnId === l.txnId);
      const isExpense = v.effectiveType === "personal_expense" && !!v.classification.categoryId;
      if (!isExpense) {
        apply.push(d({ kind: "classify", txnId: l.txnId, classification: { type: "personal_expense", categoryId: housingCategoryFor(ws, item.name), incomeSourceId: null }, scope: "this", note: `Housing: ${item.name} (linked in the housing question)` }));
        l.reclassified = true;
      } else if (wasPrevious?.reclassified) l.reclassified = true;
      if (wasPrevious?.createdManual) l.createdManual = true;
      if (v.personalShare) apply.push(d({ kind: "remove_personal_share", txnId: l.txnId }));
      apply.push(d({ kind: "housing_share", txnId: l.txnId, personalShare: toDecimalString(money(l.shareMinor, cur)) }));
    }
  }
  if (apply.length) ws = applyDecisions(ws, apply, now).ws;

  // 4. The answer itself, with the per-expense amounts (editable later; the total is their sum).
  const totalMinor = resolved.reduce((a, i) => a + i.amountMinor, 0);
  ws = recordClarifications(ws, month, { answers: [{ id: HOUSING_QUESTION_ID, answer: input.answer.trim(), finalPersonalHousing: toDecimalString(money(totalMinor, cur)) }], add: [] }, now);
  const items: HousingItem[] = resolved.map((i) => ({ name: i.name, amountMinor: i.amountMinor, links: i.links }));
  const s2 = session(ws, month);
  return { ...ws, months: { ...ws.months, [month]: { ...s2, clarifications: s2.clarifications.map((c) => (c.id === HOUSING_QUESTION_ID ? { ...c, housingItems: items } : c)) } } };
}

/** Suggested link for a confirmed amount: the only housing transaction whose description names the expense, if exactly one. */
export function suggestHousingLink(model: Pick<HousingModel, "candidates" | "items">, name: string, taken: ReadonlySet<string> = new Set()): string | null {
  const words = norm(name).split(" ").filter((w) => w.length >= 3);
  if (!words.length) return null;
  const hits = model.candidates.filter((c) => !taken.has(c.txnId) && c.housingCategory && words.some((w) => norm(c.description).split(" ").some((x) => x.startsWith(w) || w.startsWith(x) && x.length >= 4)));
  return hits.length === 1 ? hits[0].txnId : null;
}
