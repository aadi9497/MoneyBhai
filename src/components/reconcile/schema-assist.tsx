"use client";

import { Bot, CheckCircle2, CircleAlert, XCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { aiIdentifyStatementSchema, APPROVED_FIXTURE_SHA256, describeAiResult, RemoteAiRunner, type AiOutcome } from "@/lib/ai";
import { finaliseMapping, verifyProposal, type FinalisedMapping, type StatementSchemaProposal } from "@/lib/finance/schema-proposal";

/** How the mapping in use was produced (shown on the card and recorded with the import). */
export interface AppliedSchema {
  final: FinalisedMapping;
  /** e.g. "Live AI — Gemini (gemini-3.1-flash-lite)" or "Cached AI suggestion — Gemini; no new API call". */
  aiLabel: string;
  provider: string;
  model: string | null;
  /** Each confirmation as the user gave it, for the audit trail. */
  statements: string[];
}

const ROLE_TEXT: Record<string, string> = {
  transaction_date: "Transaction date", posting_date: "Posting / booking date", value_date: "Value date (evidence only)", description: "Description (merchant, payee)", memo: "Memo / details", amount: "Amount",
  debit: "Money out (debit)", credit: "Money in (credit)", direction: "Direction indicator", balance: "Balance", currency: "Currency", reference: "Reference",
  bank_category: "Bank's category", bank_type: "Bank's type", ignore: "Not used",
};
const MODE_TEXT = { signed: "one signed amount column", debit_credit: "separate money-out and money-in columns", amount_with_indicator: "unsigned amounts with a direction indicator" } as const;

/**
 * Live AI statement-structure analysis for one uploaded table (Phase 1B.1).
 * Available only in the synthetic demo AND only for an approved synthetic fixture (the server re-verifies the
 * content row by row). The AI's answer is a proposal: MoneyBhai verifies it against every row, shows what it
 * could not prove, and nothing is used until the user confirms.
 */
export function SchemaAssist({ rows, fingerprint, accountId, currency, accountKind, summaryRowIndices, applied, onApply, onDiscard }: {
  rows: string[][];
  fingerprint: string;
  accountId: string;
  currency: string;
  accountKind: string;
  summaryRowIndices: ReadonlySet<number>;
  applied: AppliedSchema | null;
  onApply: (a: AppliedSchema) => void;
  onDiscard: () => void;
}) {
  const { ws, demo, ai, aiCode } = useFinance();
  const [busy, setBusy] = useState(false);
  // Each result is bound to the exact file (fingerprint) and rows it was made for; it is never shown for another.
  const [result, setResult] = useState<{ fingerprint: string; rows: string[][]; outcome: AiOutcome<StatementSchemaProposal> } | null>(null);
  const outcome = result && result.fingerprint === fingerprint && result.rows === rows ? result.outcome : null;
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const approved = APPROVED_FIXTURE_SHA256.has(fingerprint);
  const view = outcome ? describeAiResult(outcome) : null;
  const proposal = view?.usable ? view.data : null;
  const verification = useMemo(() => (proposal ? verifyProposal(rows, proposal, { accountCurrency: currency, accountKind, summaryRowIndices }) : null), [proposal, rows, currency, accountKind, summaryRowIndices]);
  const finalised = verification ? finaliseMapping(verification, answers) : null;

  if (applied) {
    return (
      <div className="space-y-1 rounded-lg border border-brand-200 bg-brand-50 p-3 text-sm" data-testid="schema-applied">
        <p className="flex flex-wrap items-center gap-2"><Badge tone="brand">User-confirmed mapping</Badge><span className="text-xs text-ink-muted">Proposed by {applied.aiLabel}; verified by MoneyBhai against every row; confirmed by you.</span></p>
        <Button size="sm" variant="ghost" onClick={onDiscard}>Discard and map the columns manually</Button>
      </div>
    );
  }

  const unavailable = !ai?.configured
    ? "AI statement analysis: not configured on this server (local mode). The column table below is MoneyBhai's local, deterministic analysis."
    : !demo
      ? "AI statement analysis is not available for personal profiles in this phase. This file stays on this device; the column table below is MoneyBhai's local analysis."
      : !approved
        ? "AI statement analysis is limited to MoneyBhai's approved synthetic test statements in this phase. This file is not one of them, so it stays on this device; the column table below is MoneyBhai's local analysis."
        : null;

  async function analyse() {
    setBusy(true);
    setAnswers({});
    const out = await aiIdentifyStatementSchema(new RemoteAiRunner({ accessCode: aiCode }), ws!, { rows, accountId, sha256: fingerprint, summaryRowIndices });
    setResult({ fingerprint, rows, outcome: out });
    setBusy(false);
  }

  function use() {
    if (!finalised?.ok || !verification || !outcome) return;
    const statements = verification.confirmations.map((c) => `${c.question} → ${c.options.find((o) => o.value === answers[c.id])?.label ?? answers[c.id]}`);
    onApply({ final: finalised.value, aiLabel: view!.label, provider: outcome.provider, model: outcome.model, statements });
  }

  return (
    <div className="space-y-3 rounded-lg border border-line p-3 text-sm" data-testid="schema-assist">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">Statement structure</p>
        {!unavailable && (
          <Button size="sm" variant="secondary" onClick={analyse} disabled={busy} data-testid="schema-analyse">
            <Bot className="size-4" aria-hidden /> {busy ? "Analysing…" : outcome ? "Analyse again" : "Analyse structure with AI"}
          </Button>
        )}
      </div>
      {unavailable ? (
        <p className="text-xs text-ink-muted" data-testid="schema-unavailable">{unavailable}</p>
      ) : !outcome ? (
        <p className="text-xs text-ink-muted">Approved synthetic test statement. AI receives only a sanitised sample of this file&apos;s structure (header and a few rows; long numbers masked) — never the file. {aiCode ? "" : "Enter the owner access code in Settings → AI assistance first; without it no model is called."}</p>
      ) : null}

      {view && !view.usable && (
        <p className="rounded-lg bg-caution-50 px-3 py-2 text-xs text-caution-800" data-testid="schema-ai-failed">{view.label}. Nothing was changed: the column table below is MoneyBhai&apos;s local analysis (no AI).</p>
      )}

      {proposal && verification && (
        <div className="space-y-3" data-testid="schema-proposal">
          <p className="flex flex-wrap items-center gap-2">
            <Badge tone={view!.kind === "live" ? "brand" : "neutral"} data-testid="schema-source">{view!.kind === "live" ? "Live AI schema analysis" : "Cached AI suggestion"}</Badge>
            <span className="text-xs text-ink-muted">{view!.label}{view!.model ? ` (${view!.model})` : ""}. AI-proposed — not yet confirmed.</span>
          </p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[480px] text-left text-xs">
              <thead><tr className="text-ink-muted"><th className="py-1 pr-2">Column (row {proposal.headerRowIndex + 1})</th><th className="py-1 pr-2">AI-proposed meaning</th><th className="py-1">Evidence</th></tr></thead>
              <tbody>
                {proposal.columns.map((c) => (
                  <tr key={c.index} className="border-t border-line"><td className="py-1 pr-2 font-medium">{c.header}</td><td className="py-1 pr-2">{ROLE_TEXT[c.role]}</td><td className="py-1 text-ink-muted">{c.evidence}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-0.5 text-xs text-ink-muted">
            <li>Language: {proposal.language} · document: {proposal.documentKind.replace("_", " ")} · AI confidence: {proposal.confidence}</li>
            <li>Amounts: {MODE_TEXT[proposal.amount.mode]}{proposal.amount.indicatorValues ? ` (money out: ${proposal.amount.indicatorValues.moneyOut.join(", ")}; money in: ${proposal.amount.indicatorValues.moneyIn.join(", ")})` : ""}{proposal.amount.mode === "signed" ? ` · AI: positive = ${proposal.amount.positiveMeans.replace("_", " ")}` : ""}</li>
            <li>Dates: AI proposes {proposal.date.format} · numbers: decimal “{proposal.number.decimalSeparator}”, thousands “{proposal.number.thousandsSeparator}” · currency: {proposal.currency.code ?? "not stated"} ({proposal.currency.source})</li>
          </ul>

          <div>
            <p className="mb-1 text-xs font-medium">Verified by MoneyBhai against all {rows.length} rows</p>
            <ul className="space-y-0.5 text-xs" data-testid="schema-checks">
              {verification.checks.map((c, i) => (
                <li key={i} className={`flex items-start gap-1 ${c.ok ? "" : "text-negative-600"}`}>{c.ok ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-brand-700" aria-hidden /> : <XCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />}<span><span className="font-medium">{c.label}:</span> {c.detail}</span></li>
              ))}
            </ul>
          </div>
          {verification.rejectedClaims.length > 0 && (
            <ul className="space-y-0.5 rounded-lg bg-surface-muted px-3 py-2 text-xs" data-testid="schema-rejected">
              {verification.rejectedClaims.map((r, i) => <li key={i}>Overruled by the file: {r}</li>)}
            </ul>
          )}
          {verification.blockers.length > 0 && (
            <div className="rounded-lg bg-caution-50 px-3 py-2 text-xs text-negative-600" data-testid="schema-blockers">
              <p className="font-medium">This proposal cannot be used:</p>
              <ul className="list-disc pl-4">{verification.blockers.map((b, i) => <li key={i}>{b}</li>)}</ul>
              <p className="mt-1">Map the columns manually below, or analyse again.</p>
            </div>
          )}
          {verification.exclusions.length > 0 && (
            <div className="text-xs">
              <p className="font-medium">Rows that are not transactions</p>
              <ul className="list-disc pl-4 text-ink-muted" data-testid="schema-exclusions">{verification.exclusions.map((e) => <li key={e.rowIndex}>Row {e.rowIndex + 1}: “{e.text}” — {e.reason}</li>)}</ul>
            </div>
          )}

          {verification.blockers.length === 0 && verification.confirmations.length > 0 && (
            <div className="space-y-2" data-testid="schema-confirmations">
              <p className="flex items-center gap-1 text-xs font-medium"><CircleAlert className="size-3.5 text-caution-800" aria-hidden /> Needs your confirmation ({verification.confirmations.filter((c) => answers[c.id]).length}/{verification.confirmations.length})</p>
              {verification.confirmations.map((c) => (
                <fieldset key={c.id} className="rounded-lg border border-line p-2 text-xs" data-testid={`confirm-${c.id}`}>
                  <legend className="px-1 font-medium">{c.question}</legend>
                  <p className="text-ink-muted">{c.why}{c.proposed ? ` AI proposes: ${c.options.find((o) => o.value === c.proposed)?.label ?? c.proposed}.` : ""}</p>
                  <div className="mt-1 flex flex-wrap gap-3">
                    {c.options.map((o) => (
                      <label key={o.value} className="flex items-center gap-1"><input type="radio" name={`${fingerprint}-${c.id}`} checked={answers[c.id] === o.value} onChange={() => setAnswers((a) => ({ ...a, [c.id]: o.value }))} />{o.label}</label>
                    ))}
                  </div>
                </fieldset>
              ))}
            </div>
          )}
          {verification.blockers.length === 0 && (
            <Button size="sm" onClick={use} disabled={!finalised?.ok} data-testid="schema-use">Use this mapping</Button>
          )}
        </div>
      )}
    </div>
  );
}
