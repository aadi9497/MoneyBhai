/**
 * Package B — sync planning between the local copy and the encrypted server copy (pure).
 *
 * Versions are monotonic per profile (the server's compare-and-swap enforces it). The device remembers the
 * last version it synced and the highest version it has ever seen, so a server that offers an older copy
 * (rollback or restore attack) is detected. Financial records are never merged automatically: when both
 * sides changed, the user chooses — and approved months stay immutable either way.
 */
export interface LocalSyncState {
  profileId: string;
  /** Version this device last uploaded or downloaded (0 = never synced). */
  syncedVersion: number;
  /** Highest version this device has ever seen on the server (anti-rollback). */
  highestSeen: number;
  /** Local edits since syncedVersion. */
  dirty: boolean;
}

export type SyncPlan =
  | { action: "in_sync" }
  | { action: "push"; expectedVersion: number; nextVersion: number }
  | { action: "pull"; version: number }
  | { action: "conflict"; localBase: number; remote: number; message: string }
  | { action: "rollback_detected"; remote: number; highestSeen: number; message: string };

export function planSync(local: LocalSyncState, remoteLatest: number): SyncPlan {
  if (remoteLatest < local.highestSeen) {
    return { action: "rollback_detected", remote: remoteLatest, highestSeen: local.highestSeen, message: `The server offers version ${remoteLatest}, older than version ${local.highestSeen} this device has already seen. Sync is paused; nothing was changed.` };
  }
  if (remoteLatest === local.syncedVersion) return local.dirty ? { action: "push", expectedVersion: remoteLatest, nextVersion: remoteLatest + 1 } : { action: "in_sync" };
  if (!local.dirty) return { action: "pull", version: remoteLatest };
  return { action: "conflict", localBase: local.syncedVersion, remote: remoteLatest, message: `Both this device (changes since version ${local.syncedVersion}) and another device (version ${remoteLatest}) changed this profile. Choose which copy to keep; the other is kept as a local backup. Nothing is merged automatically.` };
}

/** State after a successful push or pull. */
export const afterSync = (local: LocalSyncState, version: number): LocalSyncState => ({ ...local, syncedVersion: version, highestSeen: Math.max(local.highestSeen, version), dirty: false });
