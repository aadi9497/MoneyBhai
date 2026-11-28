/**
 * Stable identifiers. Transaction IDs are derived from the transaction's own
 * content so that re-importing the same statement produces the same IDs
 * (idempotent imports). FNV-1a (64-bit) is used: deterministic, synchronous and
 * identical in the browser and on the server.
 */
export function fnv1a64(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const bytes = new TextEncoder().encode(text);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}

/** SHA-256 hex digest via Web Crypto (available in browsers and Node 22). */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

let counter = 0;
/** Unique id for user-created records (rules, shared expenses, settlements…). */
export function newId(prefix: string, now: Date = new Date()): string {
  counter = (counter + 1) % 1_000_000;
  const random = globalThis.crypto?.randomUUID?.().slice(0, 8) ?? Math.random().toString(16).slice(2, 10);
  return `${prefix}_${now.getTime().toString(36)}${counter.toString(36)}${random}`;
}
