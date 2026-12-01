/**
 * Package B — client-side encryption, recovery and sync planning (WebCrypto; synthetic data only).
 */
import { describe, expect, it } from "vitest";
import { createDemoWorkspace, emptyApp } from "@/lib/app/state";
import { changePassphrase, createKeyEnvelope, decryptSnapshot, encryptSnapshot, formatRecoveryKey, parseRecoveryKey, passphraseProblems, recoveryKitText, rotateRecoveryKey, unlockWithPassphrase, unlockWithRecoveryKey } from "@/lib/crypto/envelope";
import { afterSync, planSync } from "@/lib/sync/plan";

const PASS = "correct horse battery staple 42";
const NOW = new Date("2026-12-01T10:00:00Z");

describe("encryption and recovery", () => {
  it("a synthetic profile round-trips: encrypt on one device, unlock with the passphrase or the recovery key on another", async () => {
    const app = createDemoWorkspace(emptyApp(), NOW);
    const { envelope, dataKey, recoveryKey } = await createKeyEnvelope("p1", PASS, { now: NOW });
    expect(recoveryKey).toMatch(/^([0-9A-Z]{4}-){13}[0-9A-Z]{4}$/);
    const snap = await encryptSnapshot(dataKey, envelope, { version: 1, deviceId: "laptop", data: app });
    expect(snap.ciphertext).not.toContain("MoneyBhai");
    expect(JSON.stringify(snap)).not.toContain(app.activeId!);
    const viaPass = await unlockWithPassphrase(JSON.parse(JSON.stringify(envelope)), PASS);
    expect(await decryptSnapshot(viaPass, snap, { profileId: "p1", version: 1 })).toEqual(JSON.parse(JSON.stringify(app)));
    const viaRecovery = await unlockWithRecoveryKey(envelope, recoveryKey.toLowerCase().replace(/-/g, " "));
    expect(await decryptSnapshot(viaRecovery, snap, { profileId: "p1", version: 1 })).toEqual(JSON.parse(JSON.stringify(app)));
  }, 30_000);

  it("wrong secrets, altered envelopes and replayed or swapped snapshots are refused", async () => {
    const { envelope, dataKey, recoveryKey } = await createKeyEnvelope("p1", PASS);
    await expect(unlockWithPassphrase(envelope, "wrong passphrase here!")).rejects.toThrow(/Wrong passphrase/);
    const typo = recoveryKey.slice(0, 5) + (recoveryKey[5] === "A" ? "B" : "A") + recoveryKey.slice(6);
    await expect(unlockWithRecoveryKey(envelope, typo)).rejects.toThrow(/checksum/);
    await expect(unlockWithPassphrase({ ...envelope, profileId: "p2" }, PASS)).rejects.toThrow(/Wrong passphrase/);
    const snap = await encryptSnapshot(dataKey, envelope, { version: 3, deviceId: "d", data: { months: ["2026-11"] } });
    await expect(decryptSnapshot(dataKey, snap, { profileId: "p1", version: 2 })).rejects.toThrow(/replayed/);
    await expect(decryptSnapshot(dataKey, snap, { profileId: "p2", version: 3 })).rejects.toThrow(/another profile/);
    const tampered = { ...snap, ciphertext: snap.ciphertext.slice(0, -2) + (snap.ciphertext.endsWith("A") ? "BB" : "AA") };
    await expect(decryptSnapshot(dataKey, tampered, { profileId: "p1", version: 3 })).rejects.toThrow(/altered/);
  }, 30_000);

  it("changing the passphrase keeps the data key and the recovery key; rotating the recovery key retires the old one", async () => {
    const { envelope, dataKey, recoveryKey } = await createKeyEnvelope("p1", PASS);
    const snap = await encryptSnapshot(dataKey, envelope, { version: 1, deviceId: "d", data: { ok: true } });
    const changed = await changePassphrase(envelope, dataKey, "a brand new passphrase 2026");
    await expect(unlockWithPassphrase(changed, PASS)).rejects.toThrow();
    expect(await decryptSnapshot(await unlockWithPassphrase(changed, "a brand new passphrase 2026"), snap, { profileId: "p1", version: 1 })).toEqual({ ok: true });
    expect(await decryptSnapshot(await unlockWithRecoveryKey(changed, recoveryKey), snap, { profileId: "p1", version: 1 })).toEqual({ ok: true });
    const rotated = await rotateRecoveryKey(changed, dataKey);
    await expect(unlockWithRecoveryKey(rotated.envelope, recoveryKey)).rejects.toThrow();
    expect(await decryptSnapshot(await unlockWithRecoveryKey(rotated.envelope, rotated.recoveryKey), snap, { profileId: "p1", version: 1 })).toEqual({ ok: true });
  }, 60_000);

  it("weak passphrases are refused; KDF strength cannot be lowered; recovery codes are typo-tolerant and checked", async () => {
    expect(passphraseProblems("short")).not.toEqual([]);
    expect(passphraseProblems("aaaaaaaaaaaaaaaa")).not.toEqual([]);
    await expect(createKeyEnvelope("p1", "password1234567")).rejects.toThrow(/stronger/);
    await expect(createKeyEnvelope("p1", PASS, { iterations: 1000 })).rejects.toThrow(/600000/);
    const bytes = new Uint8Array(new ArrayBuffer(32)).map((_, i) => i * 7);
    const code = await formatRecoveryKey(bytes);
    expect(await parseRecoveryKey(code.replace(/0/g, "O").toLowerCase())).toEqual(bytes);
    expect(recoveryKitText(code, "Household", new Date("2026-12-01T00:00:00Z"))).toContain(code);
  }, 30_000);
});

describe("sync planning", () => {
  const base = { profileId: "p1", syncedVersion: 3, highestSeen: 3, dirty: false };
  it("in sync, push, pull, conflict and rollback detection", () => {
    expect(planSync(base, 3)).toEqual({ action: "in_sync" });
    expect(planSync({ ...base, dirty: true }, 3)).toEqual({ action: "push", expectedVersion: 3, nextVersion: 4 });
    expect(planSync(base, 5)).toEqual({ action: "pull", version: 5 });
    expect(planSync({ ...base, dirty: true }, 5)).toMatchObject({ action: "conflict", localBase: 3, remote: 5 });
    expect(planSync(base, 2)).toMatchObject({ action: "rollback_detected", remote: 2, highestSeen: 3 });
    expect(afterSync({ ...base, dirty: true }, 4)).toEqual({ profileId: "p1", syncedVersion: 4, highestSeen: 4, dirty: false });
  });
});
