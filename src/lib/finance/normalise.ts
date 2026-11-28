/**
 * Merchant normalisation: turns raw statement descriptions into a stable
 * merchant key used by rules, deduplication and insights. Deterministic.
 *
 *   "GREENLEAF GROCERS #212"        → "GREENLEAF GROCERS"
 *   "GREENLEAF GROCERS #212 REFUND" → "GREENLEAF GROCERS"
 *   "STREAMFLIX.COM"                → "STREAMFLIX"
 *   "PIXELCRAFT STUDIO INV-0912"    → "PIXELCRAFT STUDIO"
 */
const NOISE_PATTERNS: RegExp[] = [
  /\bREFUND\b/g,
  /\bREVERSAL\b/g,
  /#\s*\d+/g,
  /\bXX\d{2,4}\b/g,
  /\bINV-?\d+\b/g,
  /\bREF[:#]?\s*\w+\b/g,
  /\.(COM|NET|ORG|IO)\b/g,
  /\*/g,
  /\b\d{3,}\b/g,
];

export function normaliseMerchant(description: string): string {
  let text = description.toUpperCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
  for (const pattern of NOISE_PATTERNS) text = text.replace(pattern, " ");
  text = text.replace(/[^A-Z0-9&' ]+/g, " ").replace(/\s+/g, " ").trim();
  return text || description.trim().toUpperCase();
}

/** Strip characters that spreadsheet software could interpret as a formula. */
export function sanitiseCellText(text: string): string {
  const trimmed = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
  return /^[=+\-@\t\r]/.test(trimmed) ? `'${trimmed}` : trimmed;
}
