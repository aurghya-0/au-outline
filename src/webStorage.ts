import { base64ToBytes, bytesToBase64 } from "./ipc";
import type { OpenOutlineData, OutlineStorage } from "./persistence";

const DB_NAME = "au-outline-web";
const DB_VERSION = 1;
const META = "meta";
const SNAPSHOTS = "snapshots";
const RECORDS = "records";
const HISTORY = "history";
const SYNC = "sync";
const INDEX_JOURNAL = "au-outline:web-index-journal";
const RECORD_JOURNAL_PREFIX = "au-outline:web-record-journal:";

interface RecordRow {
  outlineId: string;
  bytes: Uint8Array;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB is not available in this environment"));
  }
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
      if (!db.objectStoreNames.contains(SNAPSHOTS)) db.createObjectStore(SNAPSHOTS);
      if (!db.objectStoreNames.contains(RECORDS)) {
        const store = db.createObjectStore(RECORDS, { autoIncrement: true });
        store.createIndex("outlineId", "outlineId", { unique: false });
      }
      if (!db.objectStoreNames.contains(HISTORY)) db.createObjectStore(HISTORY);
      if (!db.objectStoreNames.contains(SYNC)) db.createObjectStore(SYNC);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("failed to open IndexedDB"));
  });
  return dbPromise;
}

function requestResult<T>(req: IDBRequest<T>): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  return promise;
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
  tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  return promise;
}

function storageAvailable(): boolean {
  return typeof localStorage !== "undefined";
}

function readJournal(key: string): string | null {
  if (!storageAvailable()) return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeJournal(key: string, value: string): void {
  if (!storageAvailable()) return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // Emergency journal is best-effort; the IndexedDB write below is authoritative.
  }
}

function clearJournalIfMatches(key: string, value: string): void {
  if (!storageAvailable()) return;
  try {
    if (localStorage.getItem(key) === value) localStorage.removeItem(key);
  } catch {
    // Best-effort cleanup.
  }
}

function removeJournal(key: string): void {
  if (!storageAvailable()) return;
  try {
    localStorage.removeItem(key);
  } catch {
    // Best-effort cleanup.
  }
}

function appendRecordJournal(outlineId: string, encoded: string): void {
  const key = RECORD_JOURNAL_PREFIX + outlineId;
  const raw = readJournal(key);
  let entries: string[] = [];
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) entries = parsed.filter((item): item is string => typeof item === "string");
    } catch {
      entries = [];
    }
  }
  entries.push(encoded);
  writeJournal(key, JSON.stringify(entries));
}

function removeRecordJournalEntry(outlineId: string, encoded: string): void {
  const key = RECORD_JOURNAL_PREFIX + outlineId;
  const raw = readJournal(key);
  if (!raw) return;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      removeJournal(key);
      return;
    }
    const entries = parsed.filter((item): item is string => typeof item === "string");
    const idx = entries.indexOf(encoded);
    if (idx >= 0) entries.splice(idx, 1);
    if (entries.length === 0) removeJournal(key);
    else writeJournal(key, JSON.stringify(entries));
  } catch {
    removeJournal(key);
  }
}

function readRecordJournal(outlineId: string): string[] {
  const raw = readJournal(RECORD_JOURNAL_PREFIX + outlineId);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

async function getMeta(key: string): Promise<string | null> {
  const db = await openDb();
  const tx = db.transaction(META, "readonly");
  const value = await requestResult(tx.objectStore(META).get(key));
  return typeof value === "string" ? value : null;
}

async function putMeta(key: string, value: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(META, "readwrite");
  tx.objectStore(META).put(value, key);
  await transactionDone(tx);
}

/** Remove all browser-local outline/settings data (used when deleting an account). */
export async function clearWebStorage(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([META, SNAPSHOTS, RECORDS, HISTORY, SYNC], "readwrite");
  for (const name of [META, SNAPSHOTS, RECORDS, HISTORY, SYNC]) tx.objectStore(name).clear();
  await transactionDone(tx);
  if (storageAvailable()) {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith("au-outline:")) {
        try {
          localStorage.removeItem(key);
        } catch {
          // Best-effort journal cleanup.
        }
      }
    }
  }
}

let ownerQueue: Promise<void> = Promise.resolve();

/** Keep browser outline/settings data bound to one account; a new account starts clean. */
export function ensureWebStorageOwner(userId: string): Promise<void> {
  const run = ownerQueue.then(async () => {
    if (!userId) return;
    const current = await getMeta("owner");
    if (current === userId) return;
    if (current === null) {
      await putMeta("owner", userId);
      return;
    }
    const db = await openDb();
    const tx = db.transaction([META, SNAPSHOTS, RECORDS, HISTORY, SYNC], "readwrite");
    for (const name of [META, SNAPSHOTS, RECORDS, HISTORY, SYNC]) tx.objectStore(name).clear();
    tx.objectStore(META).put(userId, "owner");
    await transactionDone(tx);
    if (storageAvailable()) {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key?.startsWith("au-outline:")) {
          try {
            localStorage.removeItem(key);
          } catch {
            // Best-effort journal cleanup.
          }
        }
      }
    }
  });
  ownerQueue = run.catch(() => {});
  return run;
}

async function getStoreValue(storeName: string, key: string): Promise<string | null> {
  const db = await openDb();
  const tx = db.transaction(storeName, "readonly");
  const value = await requestResult(tx.objectStore(storeName).get(key));
  return typeof value === "string" ? value : null;
}

async function putStoreValue(storeName: string, key: string, value: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(storeName, "readwrite");
  tx.objectStore(storeName).put(value, key);
  await transactionDone(tx);
}

async function deleteRecords(store: IDBObjectStore, outlineId: string): Promise<void> {
  const index = store.index("outlineId");
  const keys = await requestResult(index.getAllKeys(IDBKeyRange.only(outlineId)));
  for (const key of keys) store.delete(key);
}

export class WebStorage implements OutlineStorage {
  async open(id: string): Promise<OpenOutlineData> {
    const db = await openDb();
    const tx = db.transaction([SNAPSHOTS, RECORDS], "readonly");
    const snapshotReq = tx.objectStore(SNAPSHOTS).get(id);
    const rowsReq = tx.objectStore(RECORDS).index("outlineId").getAll(IDBKeyRange.only(id));
    const [snapshotValue, rowsValue] = await Promise.all([requestResult(snapshotReq), requestResult(rowsReq)]);
    const snapshot =
      snapshotValue instanceof Uint8Array ? new Uint8Array(snapshotValue) : snapshotValue instanceof ArrayBuffer ? new Uint8Array(snapshotValue) : null;
    const rows = rowsValue as RecordRow[];
    const records: Uint8Array[] = rows.map((row) => new Uint8Array(row.bytes));

    const journal = readRecordJournal(id);
    if (journal.length > 0) {
      const journalRecords = journal.map((encoded) => base64ToBytes(encoded));
      const writeTx = db.transaction(RECORDS, "readwrite");
      const store = writeTx.objectStore(RECORDS);
      for (const bytes of journalRecords) {
        store.add({ outlineId: id, bytes } satisfies RecordRow);
      }
      await transactionDone(writeTx);
      removeJournal(RECORD_JOURNAL_PREFIX + id);
      records.push(...journalRecords);
    }
    return { snapshot, records };
  }

  journal(id: string, record: Uint8Array): void {
    appendRecordJournal(id, bytesToBase64(record));
  }

  async append(id: string, record: Uint8Array): Promise<void> {
    const encoded = bytesToBase64(record);
    appendRecordJournal(id, encoded);
    const db = await openDb();
    const tx = db.transaction(RECORDS, "readwrite");
    tx.objectStore(RECORDS).add({ outlineId: id, bytes: new Uint8Array(record) } satisfies RecordRow);
    await transactionDone(tx);
    removeRecordJournalEntry(id, encoded);
  }

  async compact(id: string, snapshot: Uint8Array): Promise<void> {
    const db = await openDb();
    const tx = db.transaction([SNAPSHOTS, RECORDS], "readwrite");
    const recordStore = tx.objectStore(RECORDS);
    await deleteRecords(recordStore, id);
    tx.objectStore(SNAPSHOTS).put(new Uint8Array(snapshot), id);
    await transactionDone(tx);
    removeJournal(RECORD_JOURNAL_PREFIX + id);
  }

  async remove(id: string): Promise<void> {
    const db = await openDb();
    const tx = db.transaction([SNAPSHOTS, RECORDS, HISTORY, SYNC], "readwrite");
    tx.objectStore(SNAPSHOTS).delete(id);
    await deleteRecords(tx.objectStore(RECORDS), id);
    tx.objectStore(HISTORY).delete(id);
    tx.objectStore(SYNC).delete(id);
    await transactionDone(tx);
    removeJournal(RECORD_JOURNAL_PREFIX + id);
  }

  async readIndex(): Promise<string | null> {
    const raw = await getMeta("index");
    const journal = readJournal(INDEX_JOURNAL);
    if (journal !== null) {
      if (raw !== journal) await putMeta("index", journal);
      clearJournalIfMatches(INDEX_JOURNAL, journal);
      return journal;
    }
    return raw;
  }

  async writeIndex(json: string): Promise<void> {
    writeJournal(INDEX_JOURNAL, json);
    await putMeta("index", json);
    clearJournalIfMatches(INDEX_JOURNAL, json);
  }

  async readHistory(id: string): Promise<string | null> {
    return getStoreValue(HISTORY, id);
  }

  async writeHistory(id: string, json: string): Promise<void> {
    await putStoreValue(HISTORY, id, json);
  }

  async readSyncState(id: string): Promise<string | null> {
    return getStoreValue(SYNC, id);
  }

  async writeSyncState(id: string, json: string): Promise<void> {
    await putStoreValue(SYNC, id, json);
  }

  async readSettings(): Promise<string | null> {
    return getMeta("settings");
  }

  async writeSettings(json: string): Promise<void> {
    await putMeta("settings", json);
  }
}

export const webStorage = new WebStorage();

export interface OutlineLease {
  release(): void;
}

async function tryAcquireOutlineLock(id: string): Promise<OutlineLease | null> {
  const { promise, resolve } = Promise.withResolvers<OutlineLease | null>();
  void navigator.locks.request(`au-outline:outline:${id}`, { ifAvailable: true }, async (lock) => {
    if (!lock) {
      resolve(null);
      return;
    }
    const held = Promise.withResolvers<void>();
    resolve({ release: () => held.resolve() });
    await held.promise;
  });
  return promise;
}

/** Acquire a cross-tab single-writer lease for one outline. */
export async function acquireOutlineLock(id: string): Promise<OutlineLease | null> {
  if (typeof navigator === "undefined" || !("locks" in navigator) || !navigator.locks) {
    return { release() {} };
  }
  const deadline = Date.now() + 1500;
  for (;;) {
    const lease = await tryAcquireOutlineLock(id);
    if (lease) return lease;
    if (Date.now() >= deadline) return null;
    const waited = Promise.withResolvers<void>();
    setTimeout(() => waited.resolve(), 50);
    await waited.promise;
  }
}
