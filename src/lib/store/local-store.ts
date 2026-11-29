/**
 * Browser-local persistence (IndexedDB, with an in-memory fallback when
 * storage is unavailable, e.g. some private windows). Every profile's records
 * stay in this browser on this device; nothing is uploaded or synced.
 * v2.0 can add an authenticated cloud store behind the same interface.
 */
import type { AppData } from "@/lib/app/state";

const DB_NAME = "moneybhai";
const STORE = "state";
const KEY = "app-v2";

let memory: AppData | null = null;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB unavailable"));
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadState(): Promise<AppData | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).get(KEY);
      request.onsuccess = () => resolve((request.result as AppData | undefined) ?? null);
      request.onerror = () => reject(request.error);
    });
  } catch {
    return memory;
  }
}

export async function saveState(state: AppData): Promise<"indexeddb" | "memory"> {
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
