/**
 * Live runtime AI verification — real model requests on the APPROVED SYNTHETIC
 * dataset only (never personal data). Needs server-side credentials:
 *   MONEYBHAI_AI_PROVIDER=gemini  GEMINI_API_KEY=…  [GEMINI_MODEL=…]
 * Prints, per operation, whether a live model answered and what was validated.
 * Run: npm run ai:live-check
 */
import { APPROVED_DATASET_IDS, AiRuntime, DEMO_DATASETS, aiConfigFromEnv, providerFromConfig, runDemoOperation, AI_OPERATIONS } from "@/lib/ai";
import { syntheticDemoContext } from "@/lib/app/demo-ledger";

const config = aiConfigFromEnv(process.env);
const provider = providerFromConfig(config);
console.log(`Provider: ${provider.name}${provider.model ? ` (${provider.model})` : ""} · credentials ${config.geminiApiKey ? "present" : "absent"} · mode ${config.mode}`);
if (!provider.live || !config.geminiApiKey) {
  console.log("LIVE AI NOT VERIFIED: set MONEYBHAI_AI_PROVIDER=gemini and GEMINI_API_KEY on the server, then run again. (Deterministic fallbacks keep MoneyBhai working without AI.)");
  process.exit(0);
}
const rt = new AiRuntime({ config: { ...config, requestsPerMinute: 30 }, provider, approvedDatasets: APPROVED_DATASET_IDS });
let live = 0;
// Insights need an approved context: a scripted synthetic approval of the dataset's own transactions (this script only).
const { context: insightsContext } = syntheticDemoContext(DEMO_DATASETS[0], ["csv", "text"], (t) =>
  t.effectiveType !== "pending" ? { type: t.effectiveType as "personal_expense", categoryId: t.categoryId } : t.amountMinor > 0 ? { type: "income", categoryId: null } : { type: "personal_expense", categoryId: "miscellaneous" },
);
for (const operation of AI_OPERATIONS) {
  const out = (await runDemoOperation(rt, DEMO_DATASETS[0].id, operation, operation === "insights" ? insightsContext : undefined)) as { status?: string; liveAi?: boolean; error?: { code: string; message: string } | string | null; notes?: string[]; data?: unknown };
  const summary = out.data && typeof out.data === "object" ? Object.entries(out.data as Record<string, unknown>).map(([k, v]) => `${k}${Array.isArray(v) ? `[${v.length}]` : ""}`).join(", ") : "—";
  console.log(`${operation.padEnd(18)} ${out.liveAi ? "LIVE " : "     "} status=${out.status ?? "error"} ${typeof out.error === "object" && out.error ? `error=${out.error.code}: ${out.error.message}` : typeof out.error === "string" ? `error=${out.error}` : `data: ${summary}`}${out.notes?.length ? ` · notes: ${out.notes.length}` : ""}`);
  if (out.liveAi) live++;
}
console.log(`${live}/${AI_OPERATIONS.length} operations answered by the live model and passed validation.`);
