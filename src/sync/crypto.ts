import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { argon2id } from "@noble/hashes/argon2.js";
import { base64ToBytes, bytesToBase64 } from "../ipc";
import { SyncApiError } from "./transport";
import type { SyncApi } from "./transport";

const MAGIC = [0x41, 0x55, 0x4f, 0x31] as const;
const HEADER = 5;
const NONCE_LEN = 24;
const FLAG_ENCRYPTED = 0x01;
const KEY_LEN = 32;
const AAD = new TextEncoder().encode("au-outline:e2e:v1");

export interface KdfParams {
  algorithm: "argon2id";
  /** Memory cost in KiB. */
  m: number;
  /** Iterations. */
  t: number;
  /** Parallelism. */
  p: number;
}

export interface SyncEncryptionMeta {
  version: 1;
  saltB64: string;
  nonceB64: string;
  wrappedKeyB64: string;
  kdf: KdfParams;
}

export const DEFAULT_KDF_PARAMS: KdfParams = { algorithm: "argon2id", m: 19_456, t: 2, p: 1 };
const RECOVERY_PREFIX = "aur1:";

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function deriveKey(passphrase: string, salt: Uint8Array, kdf: KdfParams): Uint8Array {
  if (kdf.algorithm !== "argon2id") throw new Error("unsupported encryption kdf");
  if (kdf.m < 8 || kdf.t < 1 || kdf.p < 1) throw new Error("invalid encryption kdf parameters");
  return argon2id(new TextEncoder().encode(passphrase), salt, {
    m: kdf.m,
    t: kdf.t,
    p: kdf.p,
    dkLen: KEY_LEN,
  });
}

function wrapKey(masterKey: Uint8Array, passphrase: string, kdf: KdfParams): SyncEncryptionMeta {
  if (passphrase.length < 8) throw new Error("passphrase must be at least 8 characters");
  const salt = randomBytes(16);
  const nonce = randomBytes(NONCE_LEN);
  const kek = deriveKey(passphrase, salt, kdf);
  const wrapped = xchacha20poly1305(kek, nonce, AAD).encrypt(masterKey);
  return {
    version: 1,
    saltB64: bytesToBase64(salt),
    nonceB64: bytesToBase64(nonce),
    wrappedKeyB64: bytesToBase64(wrapped),
    kdf: { ...kdf },
  };
}

function unwrapKey(meta: SyncEncryptionMeta, passphrase: string): Uint8Array {
  if (meta.version !== 1) throw new Error("unsupported encryption settings version");
  try {
    const salt = base64ToBytes(meta.saltB64);
    const nonce = base64ToBytes(meta.nonceB64);
    const wrapped = base64ToBytes(meta.wrappedKeyB64);
    if (nonce.length !== NONCE_LEN) throw new Error("bad nonce");
    const kek = deriveKey(passphrase, salt, meta.kdf);
    const key = xchacha20poly1305(kek, nonce, AAD).decrypt(wrapped);
    if (key.length !== KEY_LEN) throw new Error("bad key");
    return key;
  } catch {
    throw new Error("wrong passphrase or corrupted encryption settings");
  }
}

export interface CreatedEncryption {
  meta: SyncEncryptionMeta;
  key: Uint8Array;
  recoveryCode: string;
}

export function createEncryption(
  passphrase: string,
  kdf: KdfParams = DEFAULT_KDF_PARAMS,
): CreatedEncryption {
  const key = randomBytes(KEY_LEN);
  return {
    meta: wrapKey(key, passphrase, kdf),
    key,
    recoveryCode: recoveryCodeFromKey(key),
  };
}

export function unlockEncryption(meta: SyncEncryptionMeta, passphrase: string): Uint8Array {
  return unwrapKey(meta, passphrase);
}

export function changePassphrase(
  meta: SyncEncryptionMeta,
  oldPassphrase: string,
  newPassphrase: string,
): { meta: SyncEncryptionMeta; key: Uint8Array } {
  const key = unwrapKey(meta, oldPassphrase);
  return { meta: wrapKey(key, newPassphrase, meta.kdf), key };
}

export function recoveryCodeFromKey(key: Uint8Array): string {
  if (key.length !== KEY_LEN) throw new Error("invalid encryption key");
  return RECOVERY_PREFIX + bytesToBase64(key);
}

export function keyFromRecoveryCode(code: string): Uint8Array {
  const trimmed = code.trim();
  if (!trimmed.startsWith(RECOVERY_PREFIX)) throw new Error("invalid recovery key");
  let key: Uint8Array;
  try {
    key = base64ToBytes(trimmed.slice(RECOVERY_PREFIX.length));
  } catch {
    throw new Error("invalid recovery key");
  }
  if (key.length !== KEY_LEN) throw new Error("invalid recovery key");
  return key;
}

export function importRecoveryCode(
  code: string,
  passphrase: string,
  kdf: KdfParams = DEFAULT_KDF_PARAMS,
): { meta: SyncEncryptionMeta; key: Uint8Array } {
  const key = keyFromRecoveryCode(code);
  return { meta: wrapKey(key, passphrase, kdf), key };
}

export function keyFromBase64(value: string): Uint8Array {
  const key = base64ToBytes(value.trim());
  if (key.length !== KEY_LEN) throw new Error("invalid encryption key");
  return key;
}

export function keyToBase64(key: Uint8Array): string {
  if (key.length !== KEY_LEN) throw new Error("invalid encryption key");
  return bytesToBase64(key);
}

/** Encrypt a payload into the sync blob envelope: AUO1 | 0x01 | nonce(24) | ciphertext+tag. */
export function encryptBlob(
  payload: Uint8Array,
  key: Uint8Array,
  nonce: Uint8Array = randomBytes(NONCE_LEN),
): Uint8Array {
  if (key.length !== KEY_LEN) throw new Error("invalid encryption key");
  if (nonce.length !== NONCE_LEN) throw new Error("invalid nonce length");
  const header = new Uint8Array(HEADER + NONCE_LEN);
  header.set(MAGIC, 0);
  header[4] = FLAG_ENCRYPTED;
  header.set(nonce, HEADER);
  const ciphertext = xchacha20poly1305(key, nonce, header).encrypt(payload);
  return concat(header, ciphertext);
}

/** Decrypt an encrypted sync blob; legacy unencrypted blobs (flags 0 or raw JSON) pass through. */
export function decryptBlob(blob: Uint8Array, key: Uint8Array): Uint8Array {
  if (key.length !== KEY_LEN) throw new Error("invalid encryption key");
  if (blob.length < HEADER || !MAGIC.every((b, i) => blob[i] === b)) return blob;
  const flags = blob[4]!;
  // Legacy inner engine-framed blobs (flags 0) pass through untouched so the
  // engine can unframe them exactly as before encryption was enabled.
  if (flags === 0) return blob;
  if (flags !== FLAG_ENCRYPTED) throw new Error(`unknown sync blob flags: ${flags}`);
  if (blob.length < HEADER + NONCE_LEN + 16) throw new Error("invalid encrypted sync blob");
  const header = blob.subarray(0, HEADER + NONCE_LEN);
  const nonce = blob.subarray(HEADER, HEADER + NONCE_LEN);
  const ciphertext = blob.subarray(HEADER + NONCE_LEN);
  try {
    return xchacha20poly1305(key, nonce, header).decrypt(ciphertext);
  } catch {
    throw new Error("sync blob decryption failed (wrong key or corrupted blob)");
  }
}

export function wrapEncryptedApi(api: SyncApi, key: Uint8Array): SyncApi {
  if (key.length !== KEY_LEN) throw new Error("invalid encryption key");
  return {
    listOutlines: () => api.listOutlines(),
    getChanges: (outlineId, since, limit) => api.getChanges(outlineId, since, limit),
    deleteOutline: (outlineId) => api.deleteOutline(outlineId),
    waitForChanges: api.waitForChanges
      ? (outlineId, since, timeoutMs) => api.waitForChanges!(outlineId, since, timeoutMs)
      : undefined,
    listPublicShares: () => {
      throw new SyncApiError(403, "public sharing is not available for encrypted outlines");
    },
    putPublicShare: () => {
      throw new SyncApiError(403, "public sharing is not available for encrypted outlines");
    },
    deletePublicShare: () => {
      throw new SyncApiError(403, "public sharing is not available for encrypted outlines");
    },
    ensurePeople: () => api.ensurePeople(),
    getPeopleChanges: (since, limit) => api.getPeopleChanges(since, limit),
    waitForPeopleChanges: api.waitForPeopleChanges
      ? (since, timeoutMs) => api.waitForPeopleChanges!(since, timeoutMs)
      : undefined,
    putPeopleUpdate: (deviceId, seq, bytes) =>
      api.putPeopleUpdate(deviceId, seq, encryptBlob(bytes, key)),
    async getPeopleUpdate(cursor, expectedSha256) {
      const raw = await api.getPeopleUpdate(cursor, expectedSha256);
      return raw === null || raw.length === 0 ? raw : decryptBlob(raw, key);
    },
    getPeopleUpdates: api.getPeopleUpdates
      ? async (updates) => {
          const raw = await api.getPeopleUpdates!(updates);
          return raw.map((blob) => (blob.length === 0 ? blob : decryptBlob(blob, key)));
        }
      : undefined,
    putPeopleSnapshot: (coversCursor, bytes) =>
      api.putPeopleSnapshot(coversCursor, encryptBlob(bytes, key)),
    async getPeopleSnapshot(expectedSha256) {
      const raw = await api.getPeopleSnapshot(expectedSha256);
      return raw === null || raw.length === 0 ? raw : decryptBlob(raw, key);
    },
    listMembers: (outlineId) => api.listMembers(outlineId),
    addMember: (outlineId, username, role) => api.addMember(outlineId, username, role),
    updateMember: (outlineId, userId, role) => api.updateMember(outlineId, userId, role),
    removeMember: (outlineId, userId) => api.removeMember(outlineId, userId),
    createLiveTicket: (outlineId) => api.createLiveTicket(outlineId),
    putUpdate: (outlineId, deviceId, seq, bytes) =>
      api.putUpdate(outlineId, deviceId, seq, encryptBlob(bytes, key)),
    async getUpdate(outlineId, cursor, expectedSha256) {
      const raw = await api.getUpdate(outlineId, cursor, expectedSha256);
      return raw === null || raw.length === 0 ? raw : decryptBlob(raw, key);
    },
    getUpdates: api.getUpdates
      ? async (outlineId, updates) => {
          const raw = await api.getUpdates!(outlineId, updates);
          return raw.map((blob) => (blob.length === 0 ? blob : decryptBlob(blob, key)));
        }
      : undefined,
    putSnapshot: (outlineId, coversCursor, bytes) =>
      api.putSnapshot(outlineId, coversCursor, encryptBlob(bytes, key)),
    async getSnapshot(outlineId, expectedSha256) {
      const raw = await api.getSnapshot(outlineId, expectedSha256);
      return raw === null || raw.length === 0 ? raw : decryptBlob(raw, key);
    },
  };
}
