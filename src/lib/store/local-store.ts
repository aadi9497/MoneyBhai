/**
 * Browser-local persistence for DEMO state only (IndexedDB, with an in-memory
 * fallback when storage is unavailable, e.g. private windows). Browser storage
 * is not guaranteed permanent — the UI says so. Synthetic demo data and any user data are
 * kept per profile; v2.0 adds an authenticated cloud store behind the same interface.
 */
import type { AppState } from "@/lib/finance/types";

const DB_NAME = "moneybhai-demo";
const STORE = "state";
const KEY = "app-state-v1";

let memory: AppState | null = null;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB unavailable"));
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadState(): Promise<AppState | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).get(KEY);
      request.onsuccess = () => resolve((request.result as AppState | undefined) ?? null);
      request.onerror = () => reject(request.error);
    });
  } catch {
    return memory;
  }
}

export async function saveState(state: AppState): Promise<"indexeddb" | "memory"> {
  memory = state;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(state, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return "indexeddb";
  } catch {
    return "memory";
  }
}

export async function clearState(): Promise<void> {
  memory = null;
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    /* nothing persisted */
  }
}
