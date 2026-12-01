/**
 * GET /api/cloud/config — the PUBLIC cloud settings the browser needs (project URL and publishable key), read
 * at runtime so the same build works with or without accounts configured. Never the secret key.
 */
export async function GET() {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/$/, "");
  const publishableKey = (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "").trim();
  const configured = /^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/.test(url) && Boolean(publishableKey);
  return Response.json(configured ? { configured: true, url, publishableKey } : { configured: false }, { headers: { "cache-control": "no-store" } });
}
