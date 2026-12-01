/**
 * Package B — encrypted synchronisation of one profile's Workspace (the whole local record set, losslessly).
 *
 * Guarantees:
 *  - only ciphertext and the wrapped key envelope leave the device;
 *  - versions are compare-and-swap on the server: a stale upload never overwrites a newer copy;
 *  - a pull only replaces a local copy that has NO unsynced changes;
 *  - when both sides changed, nothing is merged or discarded automatically: both copies are returned and the
 *    user chooses; the copy not chosen is kept as a separate local backup profile (see `resolveConflict`);
 *  - a server offering an OLDER version than this device has seen (rollback) pauses sync;
 *  - a snapshot that fails authentication (tampered, replayed, wrong profile or version) is refused.
 */
import { decryptSnapshot, encryptSnapshot, type KeyEnvelope } from "@/lib/crypto/envelope";
import { fnv1a64 } from "@/lib/finance/ids";
import type { Workspace } from "@/lib/reconciliation";
import type { CloudLink } from "@/lib/store/cloud-store";
import { afterSync, planSync } from "./plan";

export interface SnapshotApi {
  latestSnapshot(profileId: string): Promise<{ version: number; snapshot: import("@/lib/crypto/envelope").EncryptedSnapshot; envelope: KeyEnvelope } | null>;
  putSnapshot(profileId: string, expectedVersion: number, snap: import("@/lib/crypto/envelope").EncryptedSnapshot, envelope: KeyEnvelope): Promise<{ ok: true; version: number } | { ok: false; latest: number }>;
}

export const workspaceHash = (ws: Workspace) => fnv1a64(JSON.stringify(ws));
export const isDirty = (link: CloudLink, ws: Workspace) => link.envelopeChanged === true || link.syncedHash !== workspaceHash(ws);

export type SyncResult =
  | { kind: "in_sync"; link: CloudLink }
  | { kind: "pushed"; link: CloudLink; version: number }
  | { kind: "pulled"; link: CloudLink; workspace: Workspace; version: number }
  | { kind: "conflict"; link: CloudLink; remote: Workspace; remoteVersion: number; remoteEnvelope: KeyEnvelope }
  | { kind: "rollback_detected"; link: CloudLink; message: string }
  | { kind: "error"; link: CloudLink; message: string };

function looksLikeWorkspace(x: unknown): x is Workspace {
  const w = x as Workspace;
  return !!w && typeof w === "object" && !!w.engine && Array.isArray(w.decisions) && typeof w.months === "object";
}

async function decryptRemote(dataKey: CryptoKey, remote: NonNullable<Awaited<ReturnType<SnapshotApi["latestSnapshot"]>>>, link: CloudLink): Promise<Workspace> {
  const data = await decryptSnapshot<unknown>(dataKey, remote.snapshot, { profileId: link.cloudProfileId, version: remote.version });
  if (!looksLikeWorkspace(data)) throw new Error("The synced copy is not a MoneyBhai profile.");
  return data;
}

export async function syncWorkspace(a: { api: SnapshotApi; link: CloudLink; ws: Workspace; dataKey: CryptoKey; deviceId: string; now?: Date }): Promise<SyncResult> {
  const { api, dataKey, deviceId } = a;
  let link = a.link;
  try {
    const remote = await api.latestSnapshot(link.cloudProfileId);
    const remoteVersion = remote?.version ?? 0;
    const dirty = isDirty(link, a.ws);
    const plan = planSync({ profileId: link.cloudProfileId, syncedVersion: link.syncedVersion, highestSeen: link.highestSeen, dirty }, remoteVersion);
    const stamp = (a.now ?? new Date()).toISOString();
    switch (plan.action) {
      case "in_sync":
        return { kind: "in_sync", link };
      case "rollback_detected":
        return { kind: "rollback_detected", link, message: plan.message };
      case "pull": {
        const workspace = await decryptRemote(dataKey, remote!, link);
        link = { ...afterSyncLink(link, plan.version, workspace, stamp), envelope: remote!.envelope };
        return { kind: "pulled", link, workspace, version: plan.version };
      }
      case "conflict": {
        const remoteWs = await decryptRemote(dataKey, remote!, link);
        link = { ...link, highestSeen: Math.max(link.highestSeen, remoteVersion) };
        return { kind: "conflict", link, remote: remoteWs, remoteVersion, remoteEnvelope: remote!.envelope };
      }
      case "push": {
        const snap = await encryptSnapshot(dataKey, link.envelope, { version: plan.nextVersion, deviceId, data: a.ws });
        const put = await api.putSnapshot(link.cloudProfileId, plan.expectedVersion, snap, link.envelope);
        if (!put.ok) return syncWorkspace({ ...a, link: { ...link, highestSeen: Math.max(link.highestSeen, put.latest) } });
        link = { ...afterSyncLink(link, put.version, a.ws, stamp), envelopeChanged: false };
        return { kind: "pushed", link, version: put.version };
      }
    }
  } catch (e) {
    return { kind: "error", link, message: e instanceof Error ? e.message : "Sync failed." };
  }
}

function afterSyncLink(link: CloudLink, version: number, ws: Workspace, at: string): CloudLink {
  const s = afterSync({ profileId: link.cloudProfileId, syncedVersion: link.syncedVersion, highestSeen: link.highestSeen, dirty: false }, version);
  return { ...link, syncedVersion: s.syncedVersion, highestSeen: s.highestSeen, syncedHash: workspaceHash(ws), lastSyncAt: at };
}

/**
 * Resolves a conflict without losing either copy. "keep_local": this device's copy becomes the new version
 * (uploaded on top of the remote one) and the remote copy is returned as a backup to keep locally.
 * "keep_remote": the remote copy replaces the local one, and this device's copy is returned as the backup.
 */
export async function resolveConflict(a: { api: SnapshotApi; link: CloudLink; local: Workspace; remote: Workspace; remoteVersion: number; choice: "keep_local" | "keep_remote"; dataKey: CryptoKey; deviceId: string; now?: Date }): Promise<{ link: CloudLink; workspace: Workspace; backup: Workspace } | { error: string }> {
  const stamp = (a.now ?? new Date()).toISOString();
  if (a.choice === "keep_remote") {
    return { link: afterSyncLink({ ...a.link, highestSeen: Math.max(a.link.highestSeen, a.remoteVersion) }, a.remoteVersion, a.remote, stamp), workspace: a.remote, backup: a.local };
  }
  const snap = await encryptSnapshot(a.dataKey, a.link.envelope, { version: a.remoteVersion + 1, deviceId: a.deviceId, data: a.local });
  const put = await a.api.putSnapshot(a.link.cloudProfileId, a.remoteVersion, snap, a.link.envelope);
  if (!put.ok) return { error: "Another device changed this profile again while you were choosing. Sync again to see the newest copy." };
  return { link: { ...afterSyncLink(a.link, put.version, a.local, stamp), envelopeChanged: false }, workspace: a.local, backup: a.remote };
}

/** First upload of an existing local profile (lossless: the whole Workspace, encrypted). */
export async function enableSync(a: { api: SnapshotApi; cloudProfileId: string; alias: string; ws: Workspace; envelope: KeyEnvelope; dataKey: CryptoKey; deviceId: string; now?: Date }): Promise<CloudLink | { error: string }> {
  const link: CloudLink = { cloudProfileId: a.cloudProfileId, alias: a.alias, syncedVersion: 0, highestSeen: 0, syncedHash: null, envelope: a.envelope, lastSyncAt: null };
  const r = await syncWorkspace({ api: a.api, link, ws: a.ws, dataKey: a.dataKey, deviceId: a.deviceId, now: a.now });
  return r.kind === "pushed" ? r.link : { error: r.kind === "error" ? r.message : `Unexpected state (${r.kind}).` };
}

/** A second device: download the newest copy of a cloud profile (after unlocking its key envelope). */
export async function downloadProfile(a: { api: SnapshotApi; cloudProfileId: string; alias: string; dataKey: CryptoKey; now?: Date }): Promise<{ link: CloudLink; workspace: Workspace } | { error: string }> {
  const remote = await a.api.latestSnapshot(a.cloudProfileId);
  if (!remote) return { error: "There is no synced copy of this profile yet." };
  const link: CloudLink = { cloudProfileId: a.cloudProfileId, alias: a.alias, syncedVersion: 0, highestSeen: 0, syncedHash: null, envelope: remote.envelope, lastSyncAt: null };
  try {
    const workspace = await decryptRemote(a.dataKey, remote, link);
    return { link: afterSyncLink(link, remote.version, workspace, (a.now ?? new Date()).toISOString()), workspace };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "The synced copy could not be opened." };
  }
}
