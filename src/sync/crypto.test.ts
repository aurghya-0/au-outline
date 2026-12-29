import { describe, expect, it } from "vitest";
import { OutlineStore } from "../store/outlineStore";
import { PeopleStore } from "../store/peopleStore";
import { frameBlob, unframeBlob } from "./blob";
import {
  changePassphrase,
  createEncryption,
  decryptBlob,
  encryptBlob,
  importRecoveryCode,
  recoveryCodeFromKey,
  unlockEncryption,
  wrapEncryptedApi,
} from "./crypto";
import type { KdfParams } from "./crypto";
import { OutlineSyncEngine } from "./engine";
import { MemorySyncApi } from "./testApi";

const FAST_KDF: KdfParams = { algorithm: "argon2id", m: 256, t: 1, p: 1 };

class State {
  raw: string | null = null;
  async read() {
    return this.raw;
  }
  async write(json: string) {
    this.raw = json;
  }
}

describe("sync encryption", () => {
  it("encrypts, decrypts, and rejects the wrong key/tampering", () => {
    const a = createEncryption("correct horse", FAST_KDF);
    const b = createEncryption("another pass", FAST_KDF);
    expect(a.key).toHaveLength(32);
    const payload = new TextEncoder().encode("secret outline contents");
    const blob = encryptBlob(payload, a.key);
    expect(blob[4]).toBe(0x01);
    expect(new TextDecoder().decode(blob)).not.toContain("secret outline");
    expect(decryptBlob(blob, a.key)).toEqual(payload);
    expect(() => decryptBlob(blob, b.key)).toThrow(/decryption failed/);
    const tampered = blob.slice();
    tampered[tampered.length - 1] ^= 1;
    expect(() => decryptBlob(tampered, a.key)).toThrow(/decryption failed/);
    // Legacy unencrypted blobs remain readable during migration (the wrapper
    // preserves the inner engine frame so unframeBlob still works).
    const legacyFrame = frameBlob(payload);
    expect(decryptBlob(legacyFrame, a.key)).toEqual(legacyFrame);
    expect(unframeBlob(decryptBlob(legacyFrame, a.key))).toEqual(payload);
    const rawJson = new TextEncoder().encode('{"seq":1}');
    expect(decryptBlob(rawJson, a.key)).toEqual(rawJson);
  });

  it("unlocks with the passphrase, rejects a bad one, and re-wraps on passphrase change", () => {
    const created = createEncryption("old passphrase", FAST_KDF);
    expect(unlockEncryption(created.meta, "old passphrase")).toEqual(created.key);
    expect(() => unlockEncryption(created.meta, "bad passphrase")).toThrow(/wrong passphrase/);
    const changed = changePassphrase(created.meta, "old passphrase", "new passphrase");
    expect(changed.key).toEqual(created.key);
    expect(() => unlockEncryption(changed.meta, "old passphrase")).toThrow(/wrong passphrase/);
    expect(unlockEncryption(changed.meta, "new passphrase")).toEqual(changed.key);
  });

  it("imports a recovery code onto a second device and gets the same key", () => {
    const first = createEncryption("device one pass", FAST_KDF);
    const code = recoveryCodeFromKey(first.key);
    const second = importRecoveryCode(code, "device two pass", FAST_KDF);
    expect(second.key).toEqual(first.key);
    expect(unlockEncryption(second.meta, "device two pass")).toEqual(first.key);
    expect(() => importRecoveryCode("bad", "device two pass", FAST_KDF)).toThrow(/recovery key/);
  });

  it("two devices converge through encrypted API wrappers and remote blobs stay opaque", async () => {
    const raw = new MemorySyncApi();
    const key = createEncryption("shared vault", FAST_KDF).key;
    const aStore = OutlineStore.empty();
    const bStore = OutlineStore.empty();
    const a = new OutlineSyncEngine({
      outlineId: "enc-outline",
      deviceId: "dev-a",
      store: aStore,
      api: wrapEncryptedApi(raw, key),
      stateStore: new State(),
      pushDebounceMs: 5000,
      pullIntervalMs: 0,
      retryBaseMs: 0,
      retryMaxMs: 0,
      snapshotUpdates: 1,
    });
    const b = new OutlineSyncEngine({
      outlineId: "enc-outline",
      deviceId: "dev-b",
      store: bStore,
      api: wrapEncryptedApi(raw, key),
      stateStore: new State(),
      pushDebounceMs: 5000,
      pullIntervalMs: 0,
      retryBaseMs: 0,
      retryMaxMs: 0,
    });
    await a.start();
    await b.start();
    aStore.insertNode({ parentId: null, text: "Encrypted note" });
    await a.syncNow();
    await b.syncNow();
    expect(bStore.rows().map((r) => bStore.getText(r.id))).toEqual(["Encrypted note"]);
    const outline = raw.outlines.get("enc-outline")!;
    for (const update of outline.updates) {
      expect(new TextDecoder().decode(update.bytes)).not.toContain("Encrypted note");
      expect(update.bytes[4]).toBe(0x01);
    }
    expect(outline.snapshot).not.toBeNull();
    expect(outline.snapshot!.bytes[4]).toBe(0x01);
    expect(new TextDecoder().decode(outline.snapshot!.bytes)).not.toContain("Encrypted note");

    const wrongKey = createEncryption("other vault", FAST_KDF).key;
    const wrongStore = OutlineStore.empty();
    const wrong = new OutlineSyncEngine({
      outlineId: "enc-outline",
      deviceId: "dev-c",
      store: wrongStore,
      api: wrapEncryptedApi(raw, wrongKey),
      stateStore: new State(),
      pushDebounceMs: 5000,
      pullIntervalMs: 0,
      retryBaseMs: 0,
      retryMaxMs: 0,
    });
    await wrong.start();
    await wrong.syncNow();
    expect(wrong.status().phase).toBe("offline");
    expect(wrong.status().error).toMatch(/decryption failed/);
    expect(wrongStore.rows()).toHaveLength(0);

    const decrypted = decryptBlob(outline.snapshot!.bytes, key);
    expect(unframeBlob(decrypted).length).toBeGreaterThan(0);

    wrong.dispose();
    wrongStore.close();
    a.dispose();
    b.dispose();
    aStore.close();
    bStore.close();
  });

  it("encrypts the people document and decrypts it on another device", async () => {
    const raw = new MemorySyncApi();
    const key = createEncryption("people vault", FAST_KDF).key;
    const aStore = PeopleStore.create();
    const bStore = PeopleStore.create();
    const a = new OutlineSyncEngine({
      outlineId: "people",
      people: true,
      deviceId: "dev-a",
      store: aStore,
      api: wrapEncryptedApi(raw, key),
      stateStore: new State(),
      pushDebounceMs: 5000,
      pullIntervalMs: 0,
      retryBaseMs: 0,
      retryMaxMs: 0,
      snapshotUpdates: 1,
    });
    const b = new OutlineSyncEngine({
      outlineId: "people",
      people: true,
      deviceId: "dev-b",
      store: bStore,
      api: wrapEncryptedApi(raw, key),
      stateStore: new State(),
      pushDebounceMs: 5000,
      pullIntervalMs: 0,
      retryBaseMs: 0,
      retryMaxMs: 0,
    });
    await a.start();
    await b.start();
    aStore.createPerson({ name: "Alice", email: "alice@example.com", phone: "+1 555 0100" }, "dev-a");
    await a.syncNow();
    await b.syncNow();
    expect(bStore.listPeople()).toMatchObject([
      { name: "Alice", email: "alice@example.com", phone: "+1 555 0100" },
    ]);
    for (const update of raw.peopleRecord.updates) {
      expect(new TextDecoder().decode(update.bytes)).not.toContain("Alice");
      expect(new TextDecoder().decode(update.bytes)).not.toContain("alice@example.com");
      expect(update.bytes[4]).toBe(0x01);
    }
    expect(raw.peopleRecord.snapshot).not.toBeNull();
    expect(new TextDecoder().decode(raw.peopleRecord.snapshot!.bytes)).not.toContain("alice@example.com");
    const wrongKey = createEncryption("wrong vault", FAST_KDF).key;
    const wrongStore = PeopleStore.empty();
    const wrong = new OutlineSyncEngine({
      outlineId: "people",
      people: true,
      deviceId: "dev-c",
      store: wrongStore,
      api: wrapEncryptedApi(raw, wrongKey),
      stateStore: new State(),
      pushDebounceMs: 5000,
      pullIntervalMs: 0,
      retryBaseMs: 0,
      retryMaxMs: 0,
    });
    await wrong.start();
    await wrong.syncNow();
    expect(wrong.status().phase).toBe("offline");
    expect(wrongStore.listPeople()).toEqual([]);
    wrong.dispose();
    wrongStore.close();
    a.dispose();
    b.dispose();
    aStore.close();
    bStore.close();
  });
});
