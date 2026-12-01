/**
 * POST /api/ai/diagnostics — protected "Test AI connection" (synthetic data
 * only, owner access code required, rate-limited, no fallback). See
 * src/lib/ai/server/diagnostics-endpoint.ts.
 */
import { aiConfigFromEnv, providerFromConfig } from "@/lib/ai";
import { createDiagnosticsHandler } from "@/lib/ai/server/diagnostics-endpoint";

export const maxDuration = 60;

const config = aiConfigFromEnv(process.env);
const handler = createDiagnosticsHandler({ config, provider: providerFromConfig(config) });

export async function POST(request: Request) {
  return handler(request);
}
