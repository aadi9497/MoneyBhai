/**
 * Package B — client-side encryption for cross-device sync and recovery. WebCrypto only (browsers and
 * Node 20+); standard primitives, no custom protocol:
 *
 *   data key (DEK)   random AES-256-GCM key; encrypts the profile snapshot. Never leaves the device unwrapped.
 *   passphrase key   PBKDF2-SHA-256 (≥ 600,000 iterations, random 16-byte salt) → AES-256-GCM key-encryption key.
 *   recovery key     32 random bytes, shown once as a printable code (Crockford base32 with a checksum);
 *                    HKDF-SHA-256 → AES-256-GCM key-encryption key.
 *   key envelope     the DEK wrapped (AES-GCM, random IV, AAD bound to profile and key id) under BOTH
 *                    key-encryption keys, plus the KDF parameters. Stored on the server next to the ciphertext;
 *                    useless without the passphrase or the recovery key.
 *   snapshot         gzip(JSON) encrypted with the DEK; AAD binds format, profile, version and key id, so a
 *                    snapshot cannot be replayed as another profile or version.
 *
 * The server never sees the passphrase, the recovery key or the DEK. Losing both the passphrase and the
 * recovery key means the synced copy cannot be decrypted (by anyone) — the local copy is unaffected.
 */
const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

export const MIN_PBKDF2_ITERATIONS = 600_000;
export const KEY_FORMAT = "moneybhai-keys/1";
export const SNAPSHOT_FORMAT = "moneybhai-snapshot/1";

type Bytes = Uint8Array<ArrayBuffer>;
/** base64url without padding — portable (browser and Node), no Buffer. */
export const b64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64 = (s: string): Bytes => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const random = (n: number): Bytes => globalThis.crypto.getRandomValues(new Uint8Array(n));

// ---------------------------------------------------------------------------
// Recovery key: 32 bytes as Crockford base32, groups of 4, with a 4-character checksum group
// ---------------------------------------------------------------------------
const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function toBase32(bytes: Uint8Array): string {
  let bits = 0, value = 0, out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function fromBase32(s: string): Bytes {
  const clean = s.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1").replace(/U/g, "V");
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const v = B32.indexOf(ch);
    if (v < 0) throw new Error("The recovery key contains an invalid character.");
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}
async function checksum(bytes: Bytes) {
  return toBase32(new Uint8Array(await subtle().digest("SHA-256", bytes)).slice(0, 3)).slice(0, 4);
}
export async function formatRecoveryKey(bytes: Bytes): Promise<string> {
  const body = toBase32(bytes);
  return `${body}${await checksum(bytes)}`.match(/.{1,4}/g)!.join("-");
}
export async function parseRecoveryKey(text: string): Promise<Bytes> {
  const clean = text.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (clean.length !== 56) throw new Error("A recovery key has 56 characters (14 groups of 4).");
  const bytes = fromBase32(clean.slice(0, 52)).slice(0, 32);
  if ((await checksum(bytes)) !== clean.slice(52)) throw new Error("The recovery key's checksum does not match — check for a typing mistake.");
  return bytes;
}

// ---------------------------------------------------------------------------
// Key derivation and wrapping
// ---------------------------------------------------------------------------
export function passphraseProblems(p: string): string[] {
  const out: string[] = [];
  if (p.length < 12) out.push("at least 12 characters");
  if (new Set(p).size < 6) out.push("more variety in characters");
  if (/^(.)\1+$/.test(p) || /^(?:password|passphrase|moneybhai|123456)/i.test(p)) out.push("not a common or repeated word");
  return out;
}

async function passphraseKek(passphrase: string, salt: Bytes, iterations: number) {
  if (iterations < MIN_PBKDF2_ITERATIONS) throw new Error(`PBKDF2 needs at least ${MIN_PBKDF2_ITERATIONS} iterations.`);
  const base = await subtle().importKey("raw", enc.encode(passphrase.normalize("NFKC")) as Bytes, "PBKDF2", false, ["deriveKey"]);
  return subtle().deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function recoveryKek(recovery: Bytes, salt: Bytes) {
  const base = await subtle().importKey("raw", recovery, "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode("moneybhai-recovery-kek-v1") as Bytes }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

interface Wrapped { iv: string; ciphertext: string }
export interface KeyEnvelope {
  format: typeof KEY_FORMAT;
  keyId: string;
  profileId: string;
  kdf: { name: "PBKDF2"; hash: "SHA-256"; iterations: number; salt: string };
  recoverySalt: string;
  byPassphrase: Wrapped;
  byRecoveryKey: Wrapped;
  createdAt: string;
}

const aad = (...parts: (string | number)[]): Bytes => enc.encode(parts.join("|")) as Bytes;
async function wrap(kek: CryptoKey, raw: Bytes, ad: Bytes): Promise<Wrapped> {
  const iv = random(12);
  return { iv: b64(iv), ciphertext: b64(new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv, additionalData: ad }, kek, raw))) };
}
async function unwrap(kek: CryptoKey, w: Wrapped, ad: Bytes): Promise<CryptoKey> {
  let raw: ArrayBuffer;
  try {
    raw = await subtle().decrypt({ name: "AES-GCM", iv: unb64(w.iv), additionalData: ad }, kek, unb64(w.ciphertext));
  } catch {
    throw new Error("Wrong passphrase or recovery key (or the key envelope was altered).");
  }
  return subtle().importKey("raw", raw, { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
}

/** Creates a new data key, its envelope and a recovery key to print. The recovery key is shown ONCE. */
export async function createKeyEnvelope(profileId: string, passphrase: string, opts: { iterations?: number; now?: Date } = {}) {
  const problems = passphraseProblems(passphrase);
  if (problems.length) throw new Error(`Choose a stronger passphrase: ${problems.join(", ")}.`);
  const keyId = b64(random(12));
  const dataKey = await subtle().generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
  const raw = new Uint8Array(await subtle().exportKey("raw", dataKey));
  const salt = random(16);
  const recoverySalt = random(16);
  const recovery = random(32);
  const iterations = opts.iterations ?? MIN_PBKDF2_ITERATIONS;
  const ad = aad("dek", profileId, keyId);
  const envelope: KeyEnvelope = {
    format: KEY_FORMAT,
    keyId,
    profileId,
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt: b64(salt) },
    recoverySalt: b64(recoverySalt),
    byPassphrase: await wrap(await passphraseKek(passphrase, salt, iterations), raw, ad),
    byRecoveryKey: await wrap(await recoveryKek(recovery, recoverySalt), raw, ad),
    createdAt: (opts.now ?? new Date()).toISOString(),
  };
  raw.fill(0);
  return { envelope, dataKey, recoveryKey: await formatRecoveryKey(recovery) };
}

export async function unlockWithPassphrase(envelope: KeyEnvelope, passphrase: string): Promise<CryptoKey> {
  return unwrap(await passphraseKek(passphrase, unb64(envelope.kdf.salt), envelope.kdf.iterations), envelope.byPassphrase, aad("dek", envelope.profileId, envelope.keyId));
}

export async function unlockWithRecoveryKey(envelope: KeyEnvelope, recoveryKey: string): Promise<CryptoKey> {
  return unwrap(await recoveryKek(await parseRecoveryKey(recoveryKey), unb64(envelope.recoverySalt)), envelope.byRecoveryKey, aad("dek", envelope.profileId, envelope.keyId));
}

/** New passphrase (e.g. after recovery): same data key, new salt; the recovery key keeps working. */
export async function changePassphrase(envelope: KeyEnvelope, dataKey: CryptoKey, newPassphrase: string): Promise<KeyEnvelope> {
  const problems = passphraseProblems(newPassphrase);
  if (problems.length) throw new Error(`Choose a stronger passphrase: ${problems.join(", ")}.`);
  const salt = random(16);
  const raw = new Uint8Array(await subtle().exportKey("raw", dataKey));
  const next = { ...envelope, kdf: { ...envelope.kdf, salt: b64(salt) }, byPassphrase: await wrap(await passphraseKek(newPassphrase, salt, envelope.kdf.iterations), raw, aad("dek", envelope.profileId, envelope.keyId)) };
  raw.fill(0);
  return next;
}

/** New recovery key (the old one stops working); shown once. */
export async function rotateRecoveryKey(envelope: KeyEnvelope, dataKey: CryptoKey) {
  const recovery = random(32);
  const recoverySalt = random(16);
  const raw = new Uint8Array(await subtle().exportKey("raw", dataKey));
  const next: KeyEnvelope = { ...envelope, recoverySalt: b64(recoverySalt), byRecoveryKey: await wrap(await recoveryKek(recovery, recoverySalt), raw, aad("dek", envelope.profileId, envelope.keyId)) };
  raw.fill(0);
  return { envelope: next, recoveryKey: await formatRecoveryKey(recovery) };
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------
export interface EncryptedSnapshot {
  format: typeof SNAPSHOT_FORMAT;
  profileId: string;
  version: number;
  keyId: string;
  deviceId: string;
  iv: string;
  ciphertext: string;
}

async function gzip(bytes: Bytes): Promise<Bytes> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
}
async function gunzip(bytes: Bytes): Promise<Bytes> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}

export async function encryptSnapshot(dataKey: CryptoKey, envelope: KeyEnvelope, s: { version: number; deviceId: string; data: unknown }): Promise<EncryptedSnapshot> {
  const iv = random(12);
  const plain = await gzip(enc.encode(JSON.stringify(s.data)) as Bytes);
  const ct = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: aad(SNAPSHOT_FORMAT, envelope.profileId, s.version, envelope.keyId) }, dataKey, plain);
  return { format: SNAPSHOT_FORMAT, profileId: envelope.profileId, version: s.version, keyId: envelope.keyId, deviceId: s.deviceId, iv: b64(iv), ciphertext: b64(new Uint8Array(ct)) };
}

/** Decrypts only the snapshot that was asked for: the profile and version are authenticated (AAD). */
export async function decryptSnapshot<T = unknown>(dataKey: CryptoKey, snap: EncryptedSnapshot, expect: { profileId: string; version: number }): Promise<T> {
  if (snap.format !== SNAPSHOT_FORMAT) throw new Error("Unknown snapshot format.");
  let plain: ArrayBuffer;
  try {
    plain = await subtle().decrypt({ name: "AES-GCM", iv: unb64(snap.iv), additionalData: aad(SNAPSHOT_FORMAT, expect.profileId, expect.version, snap.keyId) }, dataKey, unb64(snap.ciphertext));
  } catch {
    throw new Error("The synced copy could not be decrypted: wrong key, or it was altered, replayed or belongs to another profile or version.");
  }
  return JSON.parse(dec.decode(await gunzip(new Uint8Array(plain)))) as T;
}

/** Printable recovery kit (shown once; the user prints or stores it offline). */
export function recoveryKitText(recoveryKey: string, profileAlias: string, createdAt: Date) {
  return [
    "MoneyBhai — recovery kit",
    `Profile: ${profileAlias}`,
    `Created: ${createdAt.toISOString().slice(0, 10)}`,
    "",
    `Recovery key: ${recoveryKey}`,
    "",
    "Keep this offline (printed or in a password manager). With it you can open your encrypted synced copy on a new",
    "device if you forget your passphrase. MoneyBhai cannot recover it for you and never stores it. Anyone holding it",
    "and your account sign-in can read your synced records.",
  ].join("\n");
}
