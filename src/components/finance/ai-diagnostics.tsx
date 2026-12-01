"use client";

import { Activity } from "lucide-react";
import { useEffect, useState } from "react";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { describeConnectionTest, type ConnectionTestResult } from "@/lib/ai/diagnostics";
import { requestConnectionTest } from "@/lib/ai/remote";

/** Kept in this browser only. Holds diagnostic metadata (no keys, prompts or financial data). */
const STORAGE_KEY = "moneybhai.ai-connection-test.v1";

interface Saved {
  last: ConnectionTestResult | null;
  lastSuccess: ConnectionTestResult | null;
}

const isResult = (x: unknown): x is ConnectionTestResult => !!x && typeof x === "object" && typeof (x as ConnectionTestResult).kind === "string" && typeof (x as ConnectionTestResult).testedAt === "string";

function load(): Saved {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "null") as Partial<Saved> | null;
    return { last: isResult(raw?.last) ? raw.last : null, lastSuccess: isResult(raw?.lastSuccess) ? raw.lastSuccess : null };
  } catch {
    return { last: null, lastSuccess: null };
  }
}

function save(saved: Saved) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(saved));
  } catch {
    /* storage unavailable: the result still shows for this visit */
  }
}

const when = (iso: string) => new Date(iso).toLocaleString();

const SOURCE: Record<ConnectionTestResult["kind"], string> = {
  live_verified: "Genuine model reply (live AI), checked by MoneyBhai",
  failed: "No AI result — nothing was substituted (no mock, cache or local rules)",
  not_configured: "Local rules only — no AI provider is configured",
};

/**
 * AI connection status and the protected "Test AI connection" action.
 * Shows only safe diagnostics: never keys, prompts or raw provider errors.
 */
export function AiDiagnostics() {
  const { ai, aiCode } = useFinance();
  const [saved, setSaved] = useState<Saved>({ last: null, lastSuccess: null });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // Read after mount (the page is prerendered; storage exists only in the browser).
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setSaved(load()), []);

  const last = saved.last;
  const provider = !ai ? "Checking…" : ai.provider === "gemini" ? "Gemini (Google)" : "None — local mode";
  const verified = last?.kind === "live_verified";

  async function test() {
    setBusy(true);
    setNote(null);
    const out = await requestConnectionTest({ accessCode: aiCode });
    if ("result" in out && isResult(out.result)) {
      const next = { last: out.result, lastSuccess: out.result.kind === "live_verified" ? out.result : saved.lastSuccess };
      setSaved(next);
      save(next);
    } else if ("error" in out) {
      setNote(`Test not run: ${out.error.message}`);
    }
    setBusy(false);
  }

  const row = (label: string, value: React.ReactNode, testId?: string) => (
    <div className="grid grid-cols-[minmax(8rem,auto)_1fr] gap-2 py-1">
      <dt className="text-ink-muted">{label}</dt>
      <dd data-testid={testId} className="min-w-0 break-words">{value}</dd>
    </div>
  );

  return (
    <div className="space-y-3 rounded-lg border border-line p-3" data-testid="ai-diagnostics">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">AI connection</p>
        <Badge tone={verified ? "brand" : last?.kind === "failed" ? "caution" : "neutral"} data-testid="ai-connection-state">
          {verified ? "Live AI verified" : last?.kind === "failed" ? "Last test failed" : "Live AI not verified"}
        </Badge>
      </div>
      <dl className="divide-y divide-line text-sm">
        {row("Provider", provider, "ai-diag-provider")}
        {row("Model", ai?.model ?? "—", "ai-diag-model")}
        {row("API key on the server", ai ? (ai.credentialsConfigured ? "Configured (the key itself is never shown or sent to the browser)" : "Not configured") : "Checking…", "ai-diag-credentials")}
        {row("Live connectivity", verified ? `Verified at ${when(last.testedAt)}` : last ? `Not verified — last test ${when(last.testedAt)}` : "Not verified — no connection test has been run in this browser", "ai-diag-connectivity")}
        {row("Last successful test", saved.lastSuccess ? `${when(saved.lastSuccess.testedAt)} · ${saved.lastSuccess.servedModel ?? saved.lastSuccess.model ?? ""}` : "Never", "ai-diag-last-success")}
        {last && row("Last result", describeConnectionTest(last), "ai-diag-result")}
        {last && row("Result source", SOURCE[last.kind], "ai-diag-source")}
        {last?.failure && row("What to do", last.failure.action, "ai-diag-action")}
        {last?.checks && row("Checks", `${last.checks.correct}/${last.checks.total} synthetic merchants classified correctly (needs ${last.checks.required}) · nonce ${last.checks.nonceEchoed ? "echoed" : "missing"} · MoneyBhai's own keyword rules recognise ${last.checks.deterministicBaseline}/${last.checks.total}`, "ai-diag-checks")}
        {last && last.latencyMs !== null && row("Latency", `${last.latencyMs} ms`, "ai-diag-latency")}
        {last?.usage && row("Tokens", `${last.usage.inputTokens ?? "—"} in · ${last.usage.outputTokens ?? "—"} out${last.usage.thinkingTokens ? ` · ${last.usage.thinkingTokens} thinking` : ""}`, "ai-diag-tokens")}
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" disabled={busy || !ai?.diagnosticsAvailable || !aiCode} onClick={test} data-testid="ai-test-connection">
          <Activity className="size-4" aria-hidden /> {busy ? "Testing…" : "Test AI connection"}
        </Button>
        <span className="text-xs text-ink-muted">
          {!ai?.diagnosticsAvailable
            ? "Available when the server has a provider and an owner access code configured."
            : !aiCode
              ? "Enter the owner access code above to run the test."
              : "Sends one fixed synthetic test (fictional merchant names only — none of your data) to the AI provider."}
        </span>
      </div>
      {note && <p className="rounded-lg bg-caution-50 px-3 py-2 text-xs text-caution-800" data-testid="ai-diag-note">{note}</p>}
    </div>
  );
}
