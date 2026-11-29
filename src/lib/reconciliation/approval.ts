/**
 * Mandatory approval gate. A month becomes official only when:
 *   1. every gate is satisfied and every validation check passes,
 *   2. the user saw the complete preview (its hash was recorded), and the
 *      current state still produces exactly that hash, and
 *   3. the user explicitly approved — quoted verbatim. Corrections, answers
 *      and uploads are never approval.
 * Approval snapshots the ledger through the engine (immutable, versioned).
 */
import { FinanceError, approveMonth, cancelRevision, reopenMonth } from "@/lib/finance/actions";
import { isLocked } from "@/lib/finance/reconcile";
import type { MonthKey } from "@/lib/finance/types";
import { buildPreview } from "./review";
import type { Workspace } from "./types";
import { SkillError, recordDecision, session } from "./workspace";

const APPROVAL_WORDS = /\b(approve|approved|approves|approval|confirm|confirmed|finali[sz]e|finali[sz]ed|yes|go ahead|looks (good|correct|right))\b/i;
const HESITATION = /\b(not|don't|dont|do not|wait|change|but|except|however|hold|before|later|unless|if)\b/i;

/** True when the statement reads as an unconditional approval. Conservative: anything hesitant is refused. */
export function isExplicitApproval(statement: string): boolean {
  return APPROVAL_WORDS.test(statement) && !HESITATION.test(statement);
}

export function approveMonthFromPreview(ws: Workspace, month: MonthKey, input: { previewHash: string; userStatement: string; now?: Date }): Workspace {
  const now = input.now ?? new Date();
  const s = session(ws, month);
  if (isLocked(ws.engine, month)) throw new SkillError(`${month} is already approved. Reopen it (with the user's reason) to revise it.`);
  if (!isExplicitApproval(input.userStatement)) {
    throw new SkillError(`“${input.userStatement}” is not an explicit, unconditional approval. Ask: “Do you approve this complete preview for ${month} as final?” and wait for a clear yes.`);
  }
  const last = s.previews.at(-1);
  if (!last) throw new SkillError("No preview has been presented for this month. Generate and show the complete preview first.");
  const lastReopen = s.reopenings.at(-1)?.at;
  if (lastReopen && last.generatedAt < lastReopen) throw new SkillError("The month was reopened after the last preview. Generate and show a new preview.");
  if (last.hash !== input.previewHash) throw new SkillError(`The approval refers to preview ${input.previewHash}, but the latest preview shown is ${last.hash}.`);
  const current = buildPreview(ws, month, now);
  if (current.hash !== input.previewHash) throw new SkillError("The records changed after the preview was shown. Regenerate the preview, show it, and ask for approval again.");
  if (!current.readyForApproval) {
    const open = [...current.gates.sources.problems, ...current.gates.clarifications.unanswered.map((q) => q.question), ...current.gates.clarifications.generated.map((q) => q.question), ...current.validation.filter((v) => !v.ok).map((v) => `Validation failed: ${v.check}`)];
    throw new SkillError(`${month} is not ready for approval:\n- ${open.join("\n- ")}`);
  }
  let engine;
  try {
    engine = approveMonth(ws.engine, month, `Approved by the user: “${input.userStatement}” (preview v${last.version}, hash ${last.hash}).`, now);
  } catch (error) {
    if (error instanceof FinanceError) throw new SkillError(error.message);
    throw error;
  }
  const version = engine.closures[month].versions.at(-1)!.version;
  const next: Workspace = {
    ...ws,
    engine,
    updatedAt: now.toISOString(),
    months: { ...ws.months, [month]: { ...s, revision: null, approvals: [...s.approvals, { version, previewVersion: last.version, previewHash: last.hash, userStatement: input.userStatement, approvedAt: now.toISOString() }] } },
  };
  return recordDecision(next, { month, kind: "approve_month", userStatement: input.userStatement, input: { previewHash: input.previewHash }, result: `${month} approved as version ${version}` }, now);
}

/**
 * Start a draft revision of an approved month. The latest approved version
 * stays official in every output until the revised preview is explicitly
 * approved; cancelRevisionWithReason() discards the draft.
 */
export function reopenMonthWithReason(ws: Workspace, month: MonthKey, reason: string, userStatement: string, now: Date = new Date()): Workspace {
  if (!userStatement.trim()) throw new SkillError("Quote the user's request to revise this approved month.");
  let engine;
  try {
    engine = reopenMonth(ws.engine, month, reason, now);
  } catch (error) {
    if (error instanceof FinanceError) throw new SkillError(error.message);
    throw error;
  }
  const s = session(ws, month);
  const fromVersion = engine.closures[month].versions.at(-1)!.version;
  const { revision: _ignored, ...baseSession } = s;
  void _ignored;
  const next: Workspace = {
    ...ws,
    engine,
    months: {
      ...ws.months,
      [month]: {
        ...s,
        reopenings: [...s.reopenings, { at: now.toISOString(), reason }],
        revision: { startedAt: now.toISOString(), reason, fromVersion, baseSession: structuredClone(baseSession), documentIds: ws.documents.filter((d) => d.month === month).map((d) => d.id) },
      },
    },
  };
  return recordDecision(next, { month, kind: "reopen_month", userStatement, input: { reason }, result: `${month}: draft revision started from v${fromVersion}. v${fromVersion} stays official until the revised preview is approved.` }, now);
}

/** Discard the draft revision. The approved version, the month's records and its session return to how they were at reopening. */
export function cancelRevisionWithReason(ws: Workspace, month: MonthKey, userStatement: string, now: Date = new Date()): Workspace {
  if (!userStatement.trim()) throw new SkillError("Quote the user's request to cancel the revision.");
  const s = session(ws, month);
  let engine;
  try {
    engine = cancelRevision(ws.engine, month, userStatement, now);
  } catch (error) {
    if (error instanceof FinanceError) throw new SkillError(error.message);
    throw error;
  }
  const rev = s.revision;
  const keepDocs = new Set(rev?.documentIds ?? ws.documents.filter((d) => d.month === month).map((d) => d.id));
  const restoredSession = rev
    ? { ...rev.baseSession, reopenings: s.reopenings, revision: null, cancelledRevisions: [...(s.cancelledRevisions ?? []), { startedAt: rev.startedAt, cancelledAt: now.toISOString(), reason: rev.reason, cancelReason: userStatement }] }
    : { ...s, revision: null };
  const next: Workspace = {
    ...ws,
    engine,
    documents: ws.documents.filter((d) => d.month !== month || keepDocs.has(d.id)),
    months: { ...ws.months, [month]: restoredSession },
  };
  return recordDecision(next, { month, kind: "cancel_revision", userStatement, input: null, result: `${month}: draft revision discarded; v${engine.closures[month].versions.at(-1)!.version} remains official and unchanged.` }, now);
}
