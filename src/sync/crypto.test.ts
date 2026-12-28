import { describe, expect, it } from "vitest";
import { OutlineStore } from "../store/outlineStore";
import { frameBlob, sha256Hex, unframeBlob } from "./blob";
import {
  changePassphrase,
  createEncryption,
  decryptBlob,
  encryptBlob,
  importRecoveryCode,
  recoveryCodeFromKey,
  unlockEncryption,
  wrapEncryptedEndpoint,
} from "./crypto";
import type { KdfParams } from "./crypto";
import { OutlineSyncEngine } from "./engine";
import type { RemoteGetResult, SyncEndpoint } from "./transport";

const FAST_KDF: KdfParams = { algorithm: "argon2id", m: 256, t: 1, p: 1 };

function memoryEndpoint(): SyncEndpoint & { objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  const etags = new Map<string, string>();
  let n = 0;
  return {
    objects,
    async list(prefix) {
      return [...objects.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, bytes]) => ({ key, size: bytes.length, etag: etags.get(key)! }))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    },
    async get(key, etag): Promise<RemoteGetResult> {
      const bytes = objects.get(key);
      if (!bytes) return { status: 404, etag: null };
      const current = etags.get(key)!;
      if (etag && etag === current) return { status: 304, etag: current };
      return { status: 200, body: bytes.slice(), etag: current };
    },
    async put(key, bytes) {
      objects.set(key, bytes.slice());
      const etag = `e${++n}`;
      etags.set(key, etag);
      return { etag };
    },
    async delete(key) {
      objects.delete(key);
      etags.delete(key);
    },
  };
}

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
    expect(unlockEncryption(changed.meta, "new passphrase")).toEqual(created.key);
  });

  it("imports a recovery code onto a second device and gets the same key", () => {
    const first = createEncryption("device one pass", FAST_KDF);
    const code = recoveryCodeFromKey(first.key);
    const second = importRecoveryCode(code, "device two pass", FAST_KDF);
    expect(second.key).toEqual(first.key);
    expect(unlockEncryption(second.meta, "device two pass")).toEqual(first.key);
    expect(() => importRecoveryCode("bad", "device two pass", FAST_KDF)).toThrow(/recovery key/);
  });

  it("two devices converge through encrypted endpoint wrappers and remote blobs stay opaque", async () => {
    const raw = memoryEndpoint();
    const key = createEncryption("shared vault", FAST_KDF).key;
    const aEndpoint = wrapEncryptedEndpoint(raw, key);
    const bEndpoint = wrapEncryptedEndpoint(raw, key);
    const aStore = OutlineStore.empty();
    const bStore = OutlineStore.empty();
    const a = new OutlineSyncEngine({
      outlineId: "enc-outline",
      deviceId: "dev-a",
      store: aStore,
      endpoint: aEndpoint,
      stateStore: new State(),
      pushDebounceMs: 5000,
      pullIntervalMs: 0,
      retryBaseMs: 0,
      retryMaxMs: 0,
    });
    const b = new OutlineSyncEngine({
      outlineId: "enc-outline",
      deviceId: "dev-b",
      store: bStore,
      endpoint: bEndpoint,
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
    for (const [keyName, bytes] of raw.objects) {
      expect(new TextDecoder().decode(bytes)).not.toContain("Encrypted note");
      if (keyName.endsWith(".bin") || keyName.endsWith(".json")) {
        expect(bytes[4]).toBe(0x01);
      }
    }
    // A fresh wrong-key reader fails loudly instead of importing garbage.
    const wrongKey = createEncryption("other vault", FAST_KDF).key;
    const wrongStore = OutlineStore.empty();
    const wrong = new OutlineSyncEngine({
      outlineId: "enc-outline",
      deviceId: "dev-c",
      store: wrongStore,
      endpoint: wrapEncryptedEndpoint(raw, wrongKey),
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
    // Snapshot content still verifies its plaintext hash after decryption.
    const snapKey = [...raw.objects.keys()].find((key) => key.includes("/snap/"));
    if (snapKey) {
      const decrypted = decryptBlob(raw.objects.get(snapKey)!, key);
      expect(unframeBlob(decrypted).length).toBeGreaterThan(0);
      expect(await sha256Hex(decrypted)).toBe(snapKey.split("/").pop()!.slice(0, -4));
    }
    wrong.dispose();
    wrongStore.close();
    a.dispose();
    b.dispose();
    aStore.close();
    bStore.close();
  });
});
