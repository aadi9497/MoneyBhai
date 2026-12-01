/**
 * Interpreter suggestions (provisional) and user decisions (approved by the
 * user, quoted verbatim). Every decision goes through the existing engine
 * actions in src/lib/finance/actions.ts, which validate it and write the
 * audit trail; this module only translates the skill's JSON contract.
 */
import { monthKey } from "@/lib/dates";
import { money, toDecimalString } from "@/lib/money";
import {
  FinanceError,
  addManualTransaction,
  applyReimbursement,
  clearCorrection,
  deleteManualTransaction,
  deleteSharedExpense,
  confirmDate,
  correctTransaction,
  createSharedExpense,
  markNotShared,
  recordSettlement,
  resolveDuplicate,
  clearPersonalShare,
  clearHousingShare,
  clearResolution,
  updateManualTransaction,
  setFxBaseAmount,
  setHousingShare,
  setMovementReport,
  setPersonalShare,
  updateProfile,
} from "@/lib/finance/actions";
import { newId } from "@/lib/finance/ids";
import { classifyTransaction } from "@/lib/finance/classify";
import { buildTxnViews, classificationContext, isLocked } from "@/lib/finance/reconcile";
import { YOU, type SplitInput } from "@/lib/finance/shared";
import type { ClassificationSuggestion, Correction, MonthKey, ProfileState, SourceTransaction } from "@/lib/finance/types";
import { type DecisionInput, type SuggestionsInput } from "./schemas";
import type { Workspace } from "./types";
import { SkillError, addAccount, addIncomeSource, addRule, amountToMinor, applyCategoryOp, archiveRule, recordDecision, reportingCategory, validateClassification } from "./workspace";

/**
 * A transaction is identified by its ID, or by a readable selector
 * "ref:<accountId>|<YYYY-MM-DD>|<exact description>[|#n]" that must match
 * exactly one transaction (#n picks the n-th of identical rows, 1-based).
 */
export function resolveTxnId(state: ProfileState, idOrRef: string): string {
  if (!idOrRef.startsWith("ref:")) return idOrRef;
  const [accountId, date, description, occ] = idOrRef.slice(4).split("|");
  const matches = state.transactions.filter((t) => t.accountId === accountId && t.txnDate === date && t.description === description);
  if (occ) {
    const n = Number(occ.replace("#", ""));
    if (!Number.isInteger(n) || n < 1 || n > matches.length) throw new SkillError(`${idOrRef}: there are ${matches.length} matching transactions.`);
    return matches[n - 1].id;
  }
  if (matches.length !== 1) throw new SkillError(`${idOrRef} matches ${matches.length} transactions${matches.length > 1 ? " — add |#1, |#2 … or use the ID" : ""}.`);
  return matches[0].id;
}

const txnOf = (state: ProfileState, id: string): SourceTransaction => {
  const resolved = resolveTxnId(state, id);
  const t = state.transactions.find((x) => x.id === resolved);
  if (!t) throw new SkillError(`Transaction "${id}" not found. Use the IDs printed by the preview or classify commands.`);
  return t;
};

// ---------------------------------------------------------------------------
// Interpreter suggestions (precedence 6 — provisional)
// ---------------------------------------------------------------------------

export function applySuggestions(ws: Workspace, input: SuggestionsInput, now: Date = new Date()): { ws: Workspace; stored: number; messages: string[] } {
  const suggestions: Record<string, ClassificationSuggestion> = { ...(ws.engine.suggestions ?? {}) };
  const messages: string[] = [];
  const months = new Set<MonthKey>();
  for (const raw of input.suggestions) {
    const s = { ...raw, txnId: resolveTxnId(ws.engine, raw.txnId) };
    const txn = txnOf(ws.engine, s.txnId);
    const month = monthKey(txn.txnDate);
    if (isLocked(ws.engine, month)) throw new SkillError(`${month} is approved; suggestions cannot change it.`);
    if (s.type === "shared_expense") throw new SkillError(`Shared expenses need the user's participants and shares — ask instead of suggesting (txn ${s.txnId}).`);
    if (s.type === "reimbursement") throw new SkillError(`Reimbursements must be linked to what was owed by a user decision — ask instead of suggesting (txn ${s.txnId}).`);
    if (s.type !== "pending") validateClassification(ws.engine, { type: s.type, categoryId: s.categoryId, incomeSourceId: s.incomeSourceId, note: null });
    else if (s.review !== "needs_information") throw new SkillError(`An unresolved suggestion must be a question for the user (txn ${s.txnId}).`);
    suggestions[s.txnId] = {
      type: s.type, categoryId: s.type === "pending" ? null : s.categoryId, incomeSourceId: s.type === "pending" ? null : s.incomeSourceId, note: null, reason: s.reason, confidence: s.confidence, by: input.by,
      ...(s.review ? { review: s.review, merchantType: s.merchantType, question: s.question ?? null, options: s.options ?? [], evidence: s.evidence ?? null, reviewReasons: s.reviewReasons ?? [] } : {}),
    };
    months.add(month);
  }
  messages.push(`${input.suggestions.length} suggestion(s) stored as provisional interpretations. They apply only where no correction, rule, policy or known merchant decides; each must be accepted or changed by the user before the month can be approved.`);
  const next: Workspace = {
    ...ws,
    updatedAt: now.toISOString(),
    engine: { ...ws.engine, suggestions },
    interpretations: [...ws.interpretations, { id: newId("int", now), at: now.toISOString(), month: months.size === 1 ? [...months][0] : null, kind: "classification_suggestions", by: input.by, summary: `${input.suggestions.length} classification suggestion(s).` }],
  };
  return { ws: next, stored: input.suggestions.length, messages };
}

// ---------------------------------------------------------------------------
// User decisions
// ---------------------------------------------------------------------------

/** Find a shared expense by the transaction it splits or by the decision's ref label. */
function sharedExpenseId(ws: Workspace, ref: { txnId: string } | { ref: string }): string {
  if ("txnId" in ref) {
    const s = ws.engine.sharedExpenses.find((x) => x.txnId === ref.txnId);
    if (!s) throw new SkillError(`No shared expense is linked to transaction ${ref.txnId}.`);
    return s.id;
  }
  const rec = [...ws.decisions].reverse().find((d) => d.kind === "shared_expense" && (d.input as { ref?: string })?.ref === ref.ref);
  const id = rec ? /shared_[a-z0-9]+/.exec(rec.result)?.[0] : null;
  if (!id || !ws.engine.sharedExpenses.some((s) => s.id === id)) throw new SkillError(`No shared expense with ref "${ref.ref}".`);
  return id;
}

function splitFor(d: Extract<DecisionInput, { kind: "shared_expense" }>, totalMinor: number, currency: string): SplitInput {
  const { method, others, values, personalShare } = d.split;
  switch (method) {
    case "personal_share": {
      if (!personalShare) throw new SkillError("personal_share needs split.personalShare (the user's final share).");
      const share = amountToMinor(personalShare, currency);
      if (share > totalMinor) throw new SkillError("The personal share is larger than the total.");
      // The user's stated share is used exactly as given — never divided again. The rest is owed by the others together.
      return { method: "exact", totalMinor, currency, others: [others.join(" + ")], values: [share, totalMinor - share] };
    }
    case "equal":
      return { method: "equal", totalMinor, currency, others };
    case "exact":
      return { method: "exact", totalMinor, currency, others, values: values.map((v) => amountToMinor(v, currency)) };
    case "percentage":
      // Percent strings with up to 2 decimals → basis points, exactly ("33.34" → 3334).
      return { method: "percentage", totalMinor, currency, others, values: values.map((v) => amountToMinor(v, "USD")) };
    case "weights":
      return {
        method: "weights",
        totalMinor,
        currency,
        others,
        values: values.map((v) => {
          if (!/^\d+$/.test(v)) throw new SkillError(`Weight "${v}" must be a whole number.`);
          return Number(v);
        }),
      };
  }
}

const correctionOf = (c: { type: Correction["type"]; categoryId: string | null; incomeSourceId: string | null }, note: string | null = null): Correction => ({ type: c.type, categoryId: c.categoryId, incomeSourceId: c.incomeSourceId, note });

/** Possible cross-account duplicates of a manual entry: same absolute amount within 3 days on any account. */
export function similarTransactions(state: ProfileState, date: string, amountMinor: number, currency: string): SourceTransaction[] {
  const day = 86_400_000;
  return state.transactions.filter((t) => t.currency === currency && Math.abs(t.amountMinor) === Math.abs(amountMinor) && Math.abs(Date.parse(t.txnDate) - Date.parse(date)) <= 3 * day);
}

function resolveRefs(state: ProfileState, d: DecisionInput): DecisionInput {
  const r = (id: string) => resolveTxnId(state, id);
  const out = { ...d } as DecisionInput & { txnId?: string | null; expense?: { txnId: string } | { ref: string }; allocations?: { expense: { txnId: string } | { ref: string } }[] };
  if (typeof out.txnId === "string") out.txnId = r(out.txnId);
  if (out.expense && "txnId" in out.expense) out.expense = { txnId: r(out.expense.txnId) };
  if (out.allocations) out.allocations = out.allocations.map((a) => ("txnId" in a.expense ? { ...a, expense: { txnId: r(a.expense.txnId) } } : a));
  if (out.kind === "settlement" && out.txnId) out.txnId = r(out.txnId);
  if (out.kind === "remove_shared_expense" && "txnId" in out.expense) out.expense = { txnId: r(out.expense.txnId) };
  if (out.kind === "link_fee") out.purchaseTxnId = r(out.purchaseTxnId);
  if (out.kind === "consolidate") out.txnIds = out.txnIds.map(r);
  return out as DecisionInput;
}

export function applyDecision(ws: Workspace, d0: DecisionInput, now: Date = new Date()): Workspace {
  const d = resolveRefs(ws.engine, d0);
  let engine = ws.engine;
  let housingExpenses = ws.housingExpenses;
  let result = "";
  let month: MonthKey | null = null;
  const base = engine.profile.baseCurrency;
  try {
    switch (d.kind) {
      case "classify": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        if (d.classification.type === "shared_expense") throw new SkillError("Use a shared_expense decision with participants and shares.");
        if (d.classification.type === "reimbursement") throw new SkillError("Use a reimbursement decision that allocates the money to what was owed.");
        if (d.scope === "permanent" && !d.confirmPermanent) throw new SkillError("A permanent rule needs confirmPermanent: true — only when the user explicitly asked for this to apply in future. One-time corrections never become rules automatically.");
        const correction = correctionOf(d.classification, d.note);
        validateClassification(engine, correction);
        engine = correctTransaction(engine, d.txnId, correction, d.scope, now);
        // The transaction the user decided on must show their decision. A new rule can be outranked for it
        // (its own workbook classification, or a higher-priority explicit rule), so it then also gets the correction.
        const applied = classifyTransaction(txn, classificationContext(engine));
        if (d.scope !== "this" && (applied.type !== correction.type || applied.categoryId !== correction.categoryId || (correction.type === "income" && applied.incomeSourceId !== correction.incomeSourceId))) {
          engine = correctTransaction(engine, d.txnId, correction, "this", now);
        }
        result = `${txn.description}: ${d.classification.type}${d.classification.categoryId ? ` / ${d.classification.categoryId}` : ""} (scope: ${d.scope})`;
        break;
      }
      case "exclude": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        engine = correctTransaction(engine, d.txnId, { type: "excluded", categoryId: null, incomeSourceId: null, note: d.reason }, "this", now);
        result = `Excluded ${txn.description}: ${d.reason}`;
        break;
      }
      case "housing_share": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        const share = amountToMinor(d.personalShare, base);
        engine = setHousingShare(engine, d.txnId, share);
        result = `${txn.description}: personal housing share ${d.personalShare} ${base}`;
        break;
      }
      case "personal_share": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        const view = buildTxnViews(engine).find((v) => v.txn.id === txn.id)!;
        if (view.classification.categoryId && reportingCategory(ws, view.classification.categoryId) === "rent") throw new SkillError(`“${txn.description}” is a housing bill: record its personal amount with housing_share.`);
        engine = setPersonalShare(engine, d.txnId, amountToMinor(d.personalShare, base), d.reason);
        result = `${txn.description}: ${toDecimalString(money(-txn.amountMinor, txn.currency))} ${txn.currency} → personal amount ${d.personalShare} ${base} (${d.reason}); no receivable or payable created`;
        break;
      }
      case "remove_personal_share": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        engine = clearPersonalShare(engine, d.txnId);
        result = `${txn.description}: personal amount removed`;
        break;
      }
      case "remove_housing_share": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        engine = clearHousingShare(engine, d.txnId);
        result = `${txn.description}: personal housing amount removed`;
        break;
      }
      case "undo_resolution": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        engine = clearResolution(engine, d.txnId, d.resolution);
        result = `${txn.description}: ${d.resolution.replace(/_/g, " ")} decision undone`;
        break;
      }
      case "edit_manual_entry": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        const amountMinor = d.amount === undefined ? undefined : Math.sign(txn.amountMinor) * amountToMinor(d.amount, txn.currency);
        engine = updateManualTransaction(engine, d.txnId, { date: d.date, description: d.description, amountMinor, note: d.note }, now);
        const after = engine.transactions.find((t) => t.id === txn.id)!;
        result = `Manual entry ${txn.id}: “${txn.description}” ${toDecimalString(money(txn.amountMinor, txn.currency))} on ${txn.txnDate} → “${after.description}” ${toDecimalString(money(after.amountMinor, after.currency))} on ${after.txnDate}`;
        break;
      }
      case "report_movement": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        engine = setMovementReport(engine, d.txnId, d.report);
        result = `${txn.description}: ${d.report ? `also reported in Other Entries as money ${d.report} (expenditure and income unchanged)` : "Other Entries report removed"}`;
        break;
      }
      case "fx_amount": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        engine = setFxBaseAmount(engine, d.txnId, amountToMinor(d.baseAmount, base), d.note || `Confirmed by user: “${d.userStatement}”`);
        result = `${txn.description}: ${d.baseAmount} ${base} (user-confirmed settlement amount; no rate invented)`;
        break;
      }
      case "duplicate": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        engine = resolveDuplicate(engine, d.txnId, d.decision);
        result = `${txn.description}: duplicate → ${d.decision}`;
        break;
      }
      case "confirm_date": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        engine = confirmDate(engine, d.txnId);
        result = `${txn.description}: posting date confirmed as ${txn.txnDate}`;
        break;
      }
      case "not_shared": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        engine = markNotShared(engine, d.txnId);
        result = `${txn.description}: not shared`;
        break;
      }
      case "shared_expense": {
        let totalMinor: number;
        let date: string;
        let description: string;
        if (d.txnId) {
          const txn = txnOf(engine, d.txnId);
          if (d.paidBy !== YOU) throw new SkillError("The linked transaction was paid by you; set paidBy to \"you\" or omit txnId.");
          const fx = engine.resolutions.fxBaseAmounts[txn.id];
          totalMinor = txn.currency === base ? -txn.amountMinor : fx ? fx.baseAmountMinor : NaN;
          if (!Number.isFinite(totalMinor)) throw new SkillError("Confirm the base-currency amount (fx_amount) before splitting.");
          date = txn.txnDate;
          description = d.description ?? txn.description;
        } else {
          if (!d.total || !d.date) throw new SkillError("When someone else paid, give total and date.");
          totalMinor = amountToMinor(d.total, base);
          date = d.date;
          description = d.description ?? "Shared expense";
        }
        month = monthKey(date);
        engine = createSharedExpense(engine, { txnId: d.txnId, date, description, categoryId: d.categoryId, paidBy: d.paidBy, split: splitFor(d, totalMinor, base), now });
        const created = engine.sharedExpenses.at(-1)!;
        result = `${created.id}: ${description} total ${totalMinor}, your share ${created.userShareMinor}, others ${created.participants.map((p) => `${p.name} ${p.shareMinor}`).join(", ")} (minor units)`;
        break;
      }
      case "reimbursement": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        const wsNow = { ...ws, engine };
        const allocations = d.allocations.map((a) => ({ sharedExpenseId: sharedExpenseId(wsNow, a.expense), participant: a.participant, amountMinor: amountToMinor(a.amount, base) }));
        engine = applyReimbursement(engine, d.txnId, allocations, now);
        result = `${txn.description}: reimbursement allocated to ${allocations.map((a) => `${a.participant} ${a.amountMinor}`).join(", ")} — not income, not a reduction of expenses`;
        break;
      }
      case "settlement": {
        month = monthKey(d.date);
        const id = sharedExpenseId({ ...ws, engine }, d.expense);
        engine = recordSettlement(engine, { sharedExpenseId: id, participant: d.participant, kind: d.settlement, amountMinor: amountToMinor(d.amount, base), date: d.date, txnId: d.txnId, note: d.note, now });
        result = `${d.participant}: ${d.settlement} ${d.amount} ${base}`;
        break;
      }
      case "manual_entry": {
        const account = engine.accounts.find((a) => a.id === d.accountId);
        if (!account) throw new SkillError(`Unknown account "${d.accountId}".`);
        const currency = d.currency ?? account.currency;
        const minor = amountToMinor(d.amount, currency);
        const signed = d.direction === "money_out" ? -minor : minor;
        const similar = similarTransactions(engine, d.date, signed, currency);
        if (similar.length && !d.notDuplicateConfirmed) {
          throw new SkillError(`A transaction with the same amount already exists within 3 days: ${similar.map((t) => `${t.id} ${t.txnDate} “${t.description}”`).join("; ")}. Ask the user whether this is the same payment; if it is separate, set notDuplicateConfirmed: true.`);
        }
        if (d.classification) validateClassification(engine, correctionOf(d.classification));
        month = monthKey(d.date);
        engine = addManualTransaction(engine, { accountId: d.accountId, date: d.date, description: d.description, amountMinor: signed, currency, note: [d.dateBasis === "assigned" ? "Assigned accounting date (no verified transaction date)" : null, d.note, `Source: ${d.evidence}`, `User: “${d.userStatement}”`].filter(Boolean).join(" · "), dateSource: d.dateBasis === "assigned" ? "assigned" : "transaction", now });
        const created = engine.transactions.at(-1)!;
        engine = { ...engine, transactions: engine.transactions.map((t) => (t.id === created.id ? { ...t, sourceRef: d.evidence, extractionMethod: "user_statement" } : t)) };
        if (d.baseAmount) engine = setFxBaseAmount(engine, created.id, amountToMinor(d.baseAmount, base), `Confirmed by user: “${d.userStatement}”`);
        if (d.classification) engine = correctTransaction(engine, created.id, correctionOf(d.classification), "this", now);
        result = `${created.id}: manual ${d.direction} ${d.amount} ${currency} “${d.description}” on ${d.date}`;
        break;
      }
      case "link_fee": {
        const fee = txnOf(engine, d.txnId);
        const purchase = txnOf(engine, d.purchaseTxnId);
        month = monthKey(fee.txnDate);
        if (fee.amountMinor >= 0 || purchase.amountMinor >= 0) throw new SkillError("Both the fee and the purchase must be money out.");
        const view = buildTxnViews(engine).find((v) => v.txn.id === purchase.id)!;
        const categoryId = view.contribution.categoryId ?? view.classification.categoryId;
        if (!categoryId) throw new SkillError(`“${purchase.description}” has no category yet; classify it first.`);
        engine = correctTransaction(engine, fee.id, { type: "personal_expense", categoryId, incomeSourceId: null, note: `Fee on “${purchase.description}” (${purchase.txnDate}, ${purchase.id})` }, "this", now);
        result = `${fee.description}: follows “${purchase.description}” → ${categoryId}`;
        break;
      }
      case "consolidate": {
        const views = buildTxnViews(engine);
        const parts = d.txnIds.map((id) => {
          const t = txnOf(engine, id);
          return { t, v: views.find((x) => x.txn.id === t.id)! };
        });
        const months = new Set(parts.map((p) => monthKey(p.t.txnDate)));
        if (months.size !== 1) throw new SkillError("Only transactions in the same month can be consolidated.");
        month = [...months][0];
        if (new Set(parts.map((p) => p.t.id)).size !== parts.length) throw new SkillError("A transaction is listed twice.");
        for (const { t, v } of parts) {
          if (v.baseAmountMinor === null) throw new SkillError(`Confirm the ${base} amount of “${t.description}” first.`);
          if (v.sharedExpense || engine.settlements.some((x) => x.txnId === t.id) || v.housingShareMinor !== null || v.personalShare) throw new SkillError(`“${t.description}” has a split, settlement, housing share or personal amount; remove it before consolidating.`);
          if (v.movementReport) throw new SkillError(`“${t.description}” is reported in Other Entries; remove the report (report_movement null) before consolidating.`);
          if (v.effectiveType === "excluded" || v.excludedAsDuplicate) throw new SkillError(`“${t.description}” is already excluded.`);
          if (t.extractionMethod === "user_authorised_consolidation") throw new SkillError(`“${t.description}” is itself a consolidation.`);
        }
        if (d.classification.type === "shared_expense" || d.classification.type === "reimbursement") throw new SkillError("Consolidate first, then record the split or reimbursement on the consolidated transaction.");
        const correction = correctionOf(d.classification);
        validateClassification(engine, correction);
        const total = parts.reduce((a, p) => a + p.v.baseAmountMinor!, 0);
        if (total === 0) throw new SkillError("The transactions net to zero; exclude them instead (with the user's reason).");
        const accountId = d.accountId ?? parts[0].t.accountId;
        if (!parts.some((p) => p.t.accountId === accountId)) throw new SkillError("Use the account of one of the consolidated transactions.");
        const date = d.date ?? parts.map((p) => p.t.txnDate).sort().at(-1)!;
        if (monthKey(date) !== month) throw new SkillError("The consolidated date must be in the same month.");
        engine = addManualTransaction(engine, { accountId, date, description: d.description, amountMinor: total, currency: base, note: `Consolidation authorised by the user: “${d.userStatement}”`, now });
        const created = engine.transactions.at(-1)!;
        const list = parts.map((p) => `${p.t.id} “${p.t.description}” ${p.t.txnDate}`).join("; ");
        engine = { ...engine, transactions: engine.transactions.map((t) => (t.id === created.id ? { ...t, sourceRef: `Consolidates: ${list}`, extractionMethod: "user_authorised_consolidation" } : t)) };
        engine = correctTransaction(engine, created.id, correction, "this", now);
        for (const { t } of parts) engine = correctTransaction(engine, t.id, { type: "excluded", categoryId: null, incomeSourceId: null, note: `Consolidated into ${created.id} (authorised by you)` }, "this", now);
        result = `${created.id}: consolidated ${parts.length} transactions into “${d.description}” (${total} minor units); the originals are kept as excluded with provenance`;
        break;
      }
      case "remove_consolidation": {
        const c = txnOf(engine, d.txnId);
        if (c.extractionMethod !== "user_authorised_consolidation") throw new SkillError(`“${c.description}” is not a consolidation.`);
        month = monthKey(c.txnDate);
        for (const [id, corr] of Object.entries(engine.corrections)) if (corr.note === `Consolidated into ${c.id} (authorised by you)`) engine = clearCorrection(engine, id);
        if (engine.corrections[c.id]) engine = clearCorrection(engine, c.id);
        engine = deleteManualTransaction(engine, c.id);
        result = `Undid consolidation ${c.id}; the original transactions count again`;
        break;
      }
      case "update_policy": {
        const patch: Parameters<typeof updateProfile>[1] = {};
        if (d.cashPolicy) patch.cashPolicy = d.cashPolicy;
        if (d.sharedHousing !== undefined) patch.sharedHousing = d.sharedHousing;
        if (d.sharedExpenseQuestionThreshold !== undefined) patch.sharedExpenseSuggestionMinor = d.sharedExpenseQuestionThreshold === null ? Number.MAX_SAFE_INTEGER : amountToMinor(d.sharedExpenseQuestionThreshold, base);
        if (Object.keys(patch).length === 0 && d.housingExpenses === undefined) throw new SkillError("No policy change given.");
        if (Object.keys(patch).length) engine = updateProfile(engine, patch);
        if (d.housingExpenses !== undefined) housingExpenses = [...d.housingExpenses];
        result = `Policy updated (${[...Object.keys(patch), ...(d.housingExpenses !== undefined ? ["housingExpenses"] : [])].join(", ")}); open months recalculate, approved months keep their snapshots`;
        break;
      }
      case "remove_shared_expense": {
        const id = sharedExpenseId({ ...ws, engine }, d.expense);
        const expense = engine.sharedExpenses.find((x) => x.id === id)!;
        month = monthKey(expense.date);
        for (const s of engine.settlements.filter((x) => x.sharedExpenseId === id)) {
          throw new SkillError(`Remove the settlement first: ${s.participant} ${s.kind} ${s.amountMinor} on ${s.date} (it is linked to this split).`);
        }
        engine = deleteSharedExpense(engine, id);
        result = `Removed shared split ${id} (${expense.description})`;
        break;
      }
      case "remove_manual_entry": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        engine = deleteManualTransaction(engine, txn.id);
        result = `Removed manual entry “${txn.description}”`;
        break;
      }
      case "clear_correction": {
        const txn = txnOf(engine, d.txnId);
        month = monthKey(txn.txnDate);
        engine = clearCorrection(engine, txn.id);
        result = `Cleared your correction for “${txn.description}”; rules, policies and suggestions apply again`;
        break;
      }
      case "no_activity": {
        throw new SkillError("Record no activity with the source command (--action no_activity), so the source inventory and the engine coverage agree.");
      }
      case "add_account": {
        const next = addAccount(ws, d.account, now);
        return recordDecision(next, { month: null, kind: d.kind, userStatement: d.userStatement, input: d, result: `Account ${d.account.alias} added` }, now);
      }
      case "add_income_source": {
        const next = addIncomeSource(ws, d.source);
        return recordDecision(next, { month: null, kind: d.kind, userStatement: d.userStatement, input: d, result: `Income source ${d.source.name} added` }, now);
      }
      case "add_rule":
        return addRule(ws, d.rule, now);
      case "archive_rule":
        return archiveRule(ws, d.ruleId, d.userStatement, now);
      case "category":
        return applyCategoryOp(ws, d.operation, now);
    }
  } catch (error) {
    if (error instanceof FinanceError) throw new SkillError(error.message);
    throw error;
  }
  return recordDecision({ ...ws, engine, ...(housingExpenses !== ws.housingExpenses ? { housingExpenses } : {}) }, { month, kind: d.kind, userStatement: d.userStatement, input: d, result }, now);
}

/** Apply decisions in order. All or nothing: if one fails, the workspace is unchanged. */
export function applyDecisions(ws: Workspace, decisions: readonly DecisionInput[], now: Date = new Date()): { ws: Workspace; results: string[] } {
  let next = ws;
  const results: string[] = [];
  decisions.forEach((d, i) => {
    try {
      next = applyDecision(next, d, now);
      results.push(next.decisions.at(-1)?.result ?? d.kind);
    } catch (error) {
      throw new SkillError(`Decision ${i + 1} (${d.kind}) was refused — no decisions were applied: ${(error as Error).message}`);
    }
  });
  return { ws: next, results };
}
