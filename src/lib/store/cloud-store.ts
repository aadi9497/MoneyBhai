/**
 * Package B — this device's sync bookkeeping, stored separately from the records (IndexedDB key "cloud-v1"):
 * the device id and, per local profile, the linked cloud profile, the last synced version and content hash, the
 * highest version ever seen (anti-rollback) and the WRAPPED key envelope. Never a passphrase, recovery key or
 * unwrapped data key. Kept out of backups (a backup restored elsewhere must not claim this device's links).
 */
import type { KeyEnvelope } from "@/lib/crypto/envelope";

export interface CloudLink {
  cloudProfileId: string;
  alias: string;
  syncedVersion: number;
  highestSeen: number;
  /** fnv1a64 of the workspace as last synced (dirty = current hash differs). */
  syncedHash: string | null;
  envelope: KeyEnvelope;
  /** Set when the envelope changed (new passphrase or recovery key) and must be uploaded. */
  envelopeChanged?: boolean;
  lastSyncAt: string | null;
}

export interface CloudState {
  deviceId: string;
  links: Record<string, CloudLink>;
}

const DB_NAME = "moneybhai";
const STORE = "state";
const KEY = "cloud-v1";
let memory: CloudState | null = null;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB unavailable"));
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const newDeviceId = () => `device-${Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("")}`;

export async function loadCloudState(): Promise<CloudState> {
  try {
    const db = await openDb();
    const saved = await new Promise<CloudState | null>((resolve, reject) => {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).get(KEY);
      request.onsuccess = () => resolve((request.result as CloudState | undefined) ?? null);
      request.onerror = () => reject(request.error);
    });
    return saved ?? memory ?? { deviceId: newDeviceId(), links: {} };
  } catch {
    return memory ?? (memory = { deviceId: newDeviceId(), links: {} });
  }
}

export async function saveCloudState(state: CloudState): Promise<void> {
  memory = state;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(state, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* memory only */
  }
}
