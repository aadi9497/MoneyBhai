/**
 * Package B — encrypted cross-device synchronisation through the real browser client (CloudClient) and sync
 * engine, against an in-memory stand-in for Supabase. Synthetic data only.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createDemoWorkspace, emptyApp } from "@/lib/app/state";
import { CloudClient } from "@/lib/cloud/client";
import { changePassphrase, createKeyEnvelope, unlockWithPassphrase, unlockWithRecoveryKey } from "@/lib/crypto/envelope";
import type { Workspace } from "@/lib/reconciliation";
import { downloadProfile, enableSync, isDirty, resolveConflict, syncWorkspace } from "@/lib/sync/engine";
import { FAKE_OTP, FAKE_PUBLISHABLE_KEY, FAKE_SUPABASE_URL, FakeSupabase } from "./support/fake-supabase";

const PASS = "a long synthetic passphrase 2026";
const cfg = { url: FAKE_SUPABASE_URL, publishableKey: FAKE_PUBLISHABLE_KEY };
let cloud: FakeSupabase;
const device = async (email: string) => {
  const c = new CloudClient(cfg, cloud.asFetch(), null);
  await c.sendCode(email);
  await c.verifyCode(email, FAKE_OTP);
  return c;
};
const demoWs = (): Workspace => {
  const app = createDemoWorkspace(emptyApp(), new Date("2026-11-30T10:00:00Z"));
  return app.workspaces[app.activeId!];
};
const edit = (ws: Workspace, note: string): Workspace => ({ ...ws, updatedAt: note, categoryMeta: { ...ws.categoryMeta, food: { ...(ws.categoryMeta.food ?? {}), description: note } as never } });
const plaintextReached = () => cloud.seenBodies.some((b) => /Demo|Synthetic|transactions|categoryMeta|engine/.test(b));

beforeEach(() => {
  cloud = new FakeSupabase();
  cloud.invite("owner@example.test");
  cloud.invite("other@example.test");
});

describe("sign-in (invite-only)", () => {
  it("uninvited addresses cannot sign in; wrong codes fail; sessions refresh; sign-out ends access", async () => {
    const c = new CloudClient(cfg, cloud.asFetch(), null);
    await expect(c.sendCode("stranger@example.test")).rejects.toThrow();
    await c.sendCode("owner@example.test");
    await expect(c.verifyCode("owner@example.test", "000000")).rejects.toThrow();
    const s = await c.verifyCode("owner@example.test", FAKE_OTP);
    c.session = { ...s, expiresAt: Date.now() - 1 };
    expect((await c.freshSession())?.accessToken).not.toBe(s.accessToken);
    await c.signOut();
    await expect(c.listProfiles()).rejects.toThrow(/sign in/);
  });
});

describe("encrypted synchronisation across devices", () => {
  it("first device enables sync (lossless, ciphertext only); a second device signs in, unlocks and gets an identical copy", async () => {
    const a = await device("owner@example.test");
    const ws = demoWs();
    const profile = await a.createProfile("Household");
    const { envelope, dataKey } = await createKeyEnvelope(profile.id, PASS);
    const link = await enableSync({ api: a, cloudProfileId: profile.id, alias: "Household", ws, envelope, dataKey, deviceId: "laptop" });
    expect(link).toMatchObject({ syncedVersion: 1 });
    expect(plaintextReached()).toBe(false);

    const b = await device("owner@example.test");
    const [p] = await b.listProfiles();
    const remote = await b.latestSnapshot(p.id);
    const keyB = await unlockWithPassphrase(remote!.envelope, PASS);
    const got = await downloadProfile({ api: b, cloudProfileId: p.id, alias: p.alias, dataKey: keyB });
    expect("workspace" in got && got.workspace).toEqual(JSON.parse(JSON.stringify(ws)));
    await expect(unlockWithPassphrase(remote!.envelope, "a wrong passphrase 123")).rejects.toThrow(/Wrong passphrase/);
  }, 30_000);

  it("edits flow both ways; concurrent edits become a conflict that keeps BOTH copies; offline changes sync on reconnect", async () => {
    const a = await device("owner@example.test");
    const profile = await a.createProfile("Household");
    const { envelope, dataKey } = await createKeyEnvelope(profile.id, PASS);
    let wsA = demoWs();
    let linkA = (await enableSync({ api: a, cloudProfileId: profile.id, alias: "H", ws: wsA, envelope, dataKey, deviceId: "A" })) as Exclude<Awaited<ReturnType<typeof enableSync>>, { error: string }>;
    const b = await device("owner@example.test");
    const keyB = await unlockWithPassphrase((await b.latestSnapshot(profile.id))!.envelope, PASS);
    const dl = (await downloadProfile({ api: b, cloudProfileId: profile.id, alias: "H", dataKey: keyB })) as { link: typeof linkA; workspace: Workspace };
    let wsB = dl.workspace;
    let linkB = dl.link;

    // B edits and pushes; A pulls.
    wsB = edit(wsB, "edited on B");
    const pushB = await syncWorkspace({ api: b, link: linkB, ws: wsB, dataKey: keyB, deviceId: "B" });
    expect(pushB).toMatchObject({ kind: "pushed", version: 2 });
    linkB = pushB.link;
    const pullA = await syncWorkspace({ api: a, link: linkA, ws: wsA, dataKey, deviceId: "A" });
    expect(pullA.kind).toBe("pulled");
    wsA = (pullA as { workspace: Workspace }).workspace;
    linkA = pullA.link;
    expect(wsA.updatedAt).toBe("edited on B");

    // Concurrent edits: A pushes v3; B (also edited) gets a conflict with both copies.
    wsA = edit(wsA, "A offline edit");
    wsB = edit(wsB, "B concurrent edit");
    const pushA = await syncWorkspace({ api: a, link: linkA, ws: wsA, dataKey, deviceId: "A" });
    expect(pushA).toMatchObject({ kind: "pushed", version: 3 });
    linkA = pushA.link;
    const conflict = await syncWorkspace({ api: b, link: linkB, ws: wsB, dataKey: keyB, deviceId: "B" });
    expect(conflict.kind).toBe("conflict");
    if (conflict.kind !== "conflict") return;
    expect(conflict.remote.updatedAt).toBe("A offline edit");
    const kept = await resolveConflict({ api: b, link: conflict.link, local: wsB, remote: conflict.remote, remoteVersion: conflict.remoteVersion, choice: "keep_local", dataKey: keyB, deviceId: "B" });
    expect("workspace" in kept && kept.workspace.updatedAt).toBe("B concurrent edit");
    expect("backup" in kept && kept.backup.updatedAt).toBe("A offline edit"); // nothing silently lost
    expect(cloud.snapshots.at(-1)!.version).toBe(4);

    // Offline: the change stays local and dirty; on reconnect it syncs.
    const syncedA = await syncWorkspace({ api: a, link: linkA, ws: wsA, dataKey, deviceId: "A" });
    wsA = (syncedA as { workspace: Workspace }).workspace;
    linkA = syncedA.link;
    wsA = edit(wsA, "while offline");
    cloud.offline = true;
    const off = await syncWorkspace({ api: a, link: linkA, ws: wsA, dataKey, deviceId: "A" });
    expect(off.kind).toBe("error");
    expect(isDirty(off.link, wsA)).toBe(true);
    cloud.offline = false;
    expect(await syncWorkspace({ api: a, link: off.link, ws: wsA, dataKey, deviceId: "A" })).toMatchObject({ kind: "pushed", version: 5 });
    expect(plaintextReached()).toBe(false);
  }, 60_000);

  it("recovery key restores access on a new device; a new passphrase is uploaded; the old passphrase stops working", async () => {
    const a = await device("owner@example.test");
    const profile = await a.createProfile("Household");
    const { envelope, dataKey, recoveryKey } = await createKeyEnvelope(profile.id, PASS);
    const ws = demoWs();
    await enableSync({ api: a, cloudProfileId: profile.id, alias: "H", ws, envelope, dataKey, deviceId: "A" });
    const c = await device("owner@example.test");
    const remote = (await c.latestSnapshot(profile.id))!;
    const key = await unlockWithRecoveryKey(remote.envelope, recoveryKey);
    const dl = (await downloadProfile({ api: c, cloudProfileId: profile.id, alias: "H", dataKey: key })) as { link: Parameters<typeof syncWorkspace>[0]["link"]; workspace: Workspace };
    expect(dl.workspace).toEqual(JSON.parse(JSON.stringify(ws)));
    const renewed = await changePassphrase(dl.link.envelope, key, "a fresh passphrase after recovery");
    const pushed = await syncWorkspace({ api: c, link: { ...dl.link, envelope: renewed, envelopeChanged: true }, ws: dl.workspace, dataKey: key, deviceId: "C" });
    expect(pushed).toMatchObject({ kind: "pushed", version: 2 });
    const latest = (await a.latestSnapshot(profile.id))!;
    await expect(unlockWithPassphrase(latest.envelope, PASS)).rejects.toThrow();
    await unlockWithPassphrase(latest.envelope, "a fresh passphrase after recovery");
  }, 60_000);

  it("tampered snapshots are refused (local copy untouched); a rolled-back server pauses sync; other users cannot see the profile", async () => {
    const a = await device("owner@example.test");
    const profile = await a.createProfile("Household");
    const { envelope, dataKey } = await createKeyEnvelope(profile.id, PASS);
    const ws = demoWs();
    const link = (await enableSync({ api: a, cloudProfileId: profile.id, alias: "H", ws, envelope, dataKey, deviceId: "A" })) as Parameters<typeof syncWorkspace>[0]["link"];
    const pushed = await syncWorkspace({ api: a, link, ws: edit(ws, "v2"), dataKey, deviceId: "A" });
    const s = cloud.snapshots.at(-1)!;
    s.ciphertext = s.ciphertext.slice(0, -4) + (s.ciphertext.endsWith("AAAA") ? "BBBB" : "AAAA");
    const stale = { ...pushed.link, syncedVersion: 1, highestSeen: 1, syncedHash: link.syncedHash };
    const r = await syncWorkspace({ api: a, link: stale, ws, dataKey, deviceId: "A" });
    expect(r).toMatchObject({ kind: "error", message: expect.stringMatching(/altered/) });
    cloud.snapshots.pop();
    expect(await syncWorkspace({ api: a, link: pushed.link, ws: edit(ws, "v2"), dataKey, deviceId: "A" })).toMatchObject({ kind: "rollback_detected" });
    const other = await device("other@example.test");
    expect(await other.listProfiles()).toEqual([]);
    expect(await other.latestSnapshot(profile.id)).toBeNull();
    await expect(other.putSnapshot(profile.id, 1, (await other.latestSnapshot(profile.id))?.snapshot ?? { format: "moneybhai-snapshot/1", profileId: profile.id, version: 2, keyId: "k", deviceId: "x", iv: "aaaaaaaaaaaaaaaa", ciphertext: "x" }, envelope)).rejects.toThrow();
  }, 60_000);
});
