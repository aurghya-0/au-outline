import { VersionVector } from "loro-crdt";
import type { LoroDoc } from "loro-crdt";
import { frameBlob, unframeBlob } from "./blob";
import { SyncApiError } from "./transport";
import type { ChangesPage, PutResult, RemoteOutline, RemoteUpdate, SyncApi, WaitResult } from "./transport";

export interface SyncStateStore {
  read(): Promise<string | null>;
  write(json: string): Promise<void>;
}

export interface SyncState {
  version: 2;
  deviceId: string;
  /** Last server cursor whose updates have been applied locally. */
  cursor: number;
  /** Last device seq uploaded (idempotency namespace). */
  seq: number;
  lastPushedVV: Record<string, number>;
  updatesSinceSnapshot: number;
  bytesSinceSnapshot: number;
}

export function defaultSyncState(deviceId: string): SyncState {
  return {
    version: 2,
    deviceId,
    cursor: 0,
    seq: 0,
    lastPushedVV: {},
    updatesSinceSnapshot: 0,
    bytesSinceSnapshot: 0,
  };
}

function numberRecord(value: unknown, field: string): Record<string, number> {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`sync state is corrupt: ${field}`);
  }
  const out: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
      throw new Error(`sync state is corrupt: ${field}.${key}`);
    }
    out[key] = raw;
  }
  return out;
}

function nonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`sync state is corrupt: ${field}`);
  }
  return value;
}

export function parseSyncState(raw: string, fallbackDeviceId: string): SyncState {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("sync state is corrupt: invalid JSON");
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error("sync state is corrupt: root");
  }
  const obj = data as Record<string, unknown>;
  // v1 state belonged to the removed Worker/object-store protocol; start clean on the first-party server.
  if (obj.version === 1) return defaultSyncState(fallbackDeviceId);
  if (obj.version !== 2) throw new Error("sync state is corrupt: version");
  const deviceId =
    typeof obj.deviceId === "string" && obj.deviceId.length > 0 ? obj.deviceId : fallbackDeviceId;
  return {
    version: 2,
    deviceId,
    cursor: nonNegativeInt(obj.cursor ?? 0, "cursor"),
    seq: nonNegativeInt(obj.seq ?? 0, "seq"),
    lastPushedVV: numberRecord(obj.lastPushedVV, "lastPushedVV"),
    updatesSinceSnapshot: nonNegativeInt(obj.updatesSinceSnapshot ?? 0, "updatesSinceSnapshot"),
    bytesSinceSnapshot: nonNegativeInt(obj.bytesSinceSnapshot ?? 0, "bytesSinceSnapshot"),
  };
}

export type SyncPhase = "syncing" | "synced" | "pending" | "offline";

export interface SyncStatus {
  phase: SyncPhase;
  pending: number;
  error?: string;
}

/** Minimal CRDT document surface shared by outlines and the account people doc. */
export interface SyncDocument {
  readonly doc: LoroDoc;
  subscribe(fn: () => void): () => void;
  versionVector(): VersionVector;
  hasChangesSince(from: VersionVector): boolean;
  exportUpdate(from?: VersionVector): Uint8Array;
  importUpdate(bytes: Uint8Array): void;
  importUpdates(updates: readonly Uint8Array[]): void;
  save(): Uint8Array;
}

export interface SyncEngineOptions {
  outlineId: string;
  deviceId: string;
  store: SyncDocument;
  api: SyncApi;
  /** Use the owner-only account people document endpoints instead of outline endpoints. */
  people?: boolean;
  stateStore: SyncStateStore;
  /** Debounce for auto-push after local edits. */
  pushDebounceMs?: number;
  /** Auto pull interval while the engine is alive; 0 disables. */
  pullIntervalMs?: number;
  /** Retry backoff after a sync error; retryMaxMs 0 disables automatic retries. */
  retryBaseMs?: number;
  retryMaxMs?: number;
  snapshotUpdates?: number;
  snapshotBytes?: number;
  onStatus?: (status: SyncStatus) => void;
  /** Long-poll timeout (ms) for remote cursor changes; 0 disables the live watcher. */
  waitTimeoutMs?: number;
  /** Called before remote changes are merged over local pending edits; save a recovery checkpoint here. */
  onConflictMerge?: () => void | Promise<void>;
  /** Called once when the server reports this outline deleted (tombstone, 410, or wait result). */
  onRemoteDelete?: () => void;
  /** Viewer mode: pull remote updates but never push local edits or snapshots. */
  readOnly?: boolean;
  /** Shared outline mode: a 404 from the server means access was revoked. */
  remoteRequired?: boolean;
}

function vvFromRecord(record: Record<string, number>): VersionVector {
  return VersionVector.parseJSON(
    new Map(Object.entries(record)) as Map<`${number}`, number>,
  );
}

function recordFromVV(vv: VersionVector): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [peer, counter] of vv.toJSON()) out[String(peer)] = counter;
  return out;
}

/** Remote outline ids present on the server (active or tombstoned). */
export async function listRemoteOutlines(api: SyncApi): Promise<RemoteOutline[]> {
  return api.listOutlines();
}

/** Updates fetched concurrently per pull chunk; imports stay cursor-ordered. */
const PULL_FETCH_CONCURRENCY = 6;
/** Max updates merged/state-saved in one pull chunk (bounds memory and UI/fsync work). */
const PULL_IMPORT_BATCH = 50;
/** Keep a batch response well under the Rust/browser response cap. */
const MAX_UPDATE_BATCH_BYTES = 32 * 1024 * 1024;

interface UpdateBatchResult {
  blobs: Array<Uint8Array | undefined>;
  error: unknown;
}

async function fetchUpdateBatch(
  api: SyncApi,
  outlineId: string,
  updates: readonly RemoteUpdate[],
  people: boolean,
): Promise<UpdateBatchResult> {
  if (updates.length === 0) return { blobs: [], error: null };
  const totalBytes = updates.reduce((sum, update) => sum + update.size, 0);
  const getUpdates = people ? api.getPeopleUpdates : api.getUpdates;
  if (typeof getUpdates === "function" && totalBytes <= MAX_UPDATE_BATCH_BYTES) {
    try {
      const blobs = people
        ? await api.getPeopleUpdates!(updates)
        : await api.getUpdates!(outlineId, updates);
      if (blobs.length !== updates.length) {
        throw new SyncApiError(502, "download updates failed: incomplete batch");
      }
      return { blobs, error: null };
    } catch (error) {
      // Servers before batched update downloads return 404/405 for the range route.
      if (!(error instanceof SyncApiError) || (error.status !== 404 && error.status !== 405)) {
        return { blobs: new Array(updates.length).fill(undefined), error };
      }
    }
  }
  const results: Array<Uint8Array | undefined> = new Array(updates.length);
  let next = 0;
  let failure: unknown = null;
  const workers = Array.from(
    { length: Math.min(PULL_FETCH_CONCURRENCY, updates.length) },
    async () => {
      while (failure === null) {
        const index = next++;
        if (index >= updates.length) return;
        const update = updates[index]!;
        try {
          const raw = people
            ? await api.getPeopleUpdate(update.cursor, update.sha256)
            : await api.getUpdate(outlineId, update.cursor, update.sha256);
          if (raw === null) throw new Error(`missing sync update ${update.cursor}`);
          results[index] = raw;
        } catch (error) {
          failure ??= error;
          return;
        }
      }
    },
  );
  await Promise.all(workers);
  return { blobs: results, error: failure };
}

/**
 * One outline's sync loop: push local commits as device-sequenced opaque update
 * frames, pull cursor-ordered updates/snapshots, and compact when due.
 */
export class OutlineSyncEngine {
  readonly outlineId: string;
  readonly #store: SyncDocument;
  readonly #api: SyncApi;
  readonly #people: boolean;
  readonly #stateStore: SyncStateStore;
  readonly #pushDebounceMs: number;
  readonly #pullIntervalMs: number;
  readonly #retryBaseMs: number;
  readonly #retryMaxMs: number;
  readonly #snapshotUpdates: number;
  readonly #snapshotBytes: number;
  readonly #onStatus: ((status: SyncStatus) => void) | undefined;
  readonly #fallbackDeviceId: string;
  readonly #waitTimeoutMs: number;
  readonly #onConflictMerge: (() => void | Promise<void>) | undefined;
  readonly #onRemoteDelete: (() => void) | undefined;
  readonly #readOnly: boolean;
  readonly #remoteRequired: boolean;

  #state: SyncState | null = null;
  #localChanges = 0;
  #pushedChanges = 0;
  #inFlight = 0;
  #lastError: string | undefined;
  #retryAttempt = 0;
  #queue: Promise<void> = Promise.resolve();
  #unsubscribe: (() => void) | null = null;
  #pushTimer: ReturnType<typeof setTimeout> | null = null;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  #pullTimer: ReturnType<typeof setInterval> | null = null;
  #applyingRemote = false;
  #disposed = false;
  #compactQueued = false;
  #lastStatus: SyncStatus | null = null;
  #waitError: string | undefined;
  #watching = false;
  #remoteDeleted = false;
  #ownPushCursors = new Set<number>();

  constructor(opts: SyncEngineOptions) {
    this.outlineId = opts.outlineId;
    this.#store = opts.store;
    this.#api = opts.api;
    this.#people = opts.people === true;
    this.#stateStore = opts.stateStore;
    this.#pushDebounceMs = opts.pushDebounceMs ?? 2000;
    this.#pullIntervalMs = opts.pullIntervalMs ?? 20_000;
    this.#retryBaseMs = opts.retryBaseMs ?? 1000;
    this.#retryMaxMs = opts.retryMaxMs ?? 60_000;
    this.#snapshotUpdates = opts.snapshotUpdates ?? 512;
    this.#snapshotBytes = opts.snapshotBytes ?? 2 * 1024 * 1024;
    this.#onStatus = opts.onStatus;
    this.#fallbackDeviceId = opts.deviceId;
    this.#waitTimeoutMs = opts.waitTimeoutMs ?? 0;
    this.#onConflictMerge = opts.onConflictMerge;
    this.#onRemoteDelete = opts.onRemoteDelete;
    this.#readOnly = opts.readOnly === true;
    this.#remoteRequired = opts.remoteRequired === true;
  }

  /** Load persisted sync state, subscribe to local edits and start timers. */
  async start(): Promise<void> {
    if (this.#state !== null) return;
    const raw = await this.#stateStore.read();
    const state =
      raw === null ? defaultSyncState(this.#fallbackDeviceId) : parseSyncState(raw, this.#fallbackDeviceId);
    this.#state = state;
    this.#compactQueued =
      state.updatesSinceSnapshot >= this.#snapshotUpdates ||
      state.bytesSinceSnapshot >= this.#snapshotBytes;
    if (this.#store.hasChangesSince(vvFromRecord(state.lastPushedVV))) {
      this.#localChanges = 1;
      this.#pushedChanges = 0;
    }
    this.#unsubscribe = this.#store.subscribe(() => {
      if (this.#applyingRemote || this.#readOnly) return;
      this.#localChanges++;
      this.#schedulePush();
      this.#emitStatus();
    });
    if (this.#pullIntervalMs > 0) {
      this.#pullTimer = setInterval(() => {
        void this.pull();
      }, this.#pullIntervalMs);
    }
    this.#startWatcher();
    this.#emitStatus();
  }

  status(): SyncStatus {
    const pending = Math.max(0, this.#localChanges - this.#pushedChanges);
    if (this.#lastError) return { phase: "offline", pending, error: this.#lastError };
    if (this.#waitError) return { phase: "offline", pending };
    if (this.#inFlight > 0) return { phase: "syncing", pending };
    if (pending > 0) return { phase: "pending", pending };
    return { phase: "synced", pending: 0 };
  }

  /** Push local changes then pull remote changes, in one serialised step. */
  syncNow(): Promise<void> {
    this.#clearRetry();
    return this.#enqueue(async () => {
      const hadLocal = !this.#readOnly && this.#hasLocalPending();
      const ownCursor = this.#readOnly ? null : await this.#push();
      await this.#pull(hadLocal, ownCursor);
    });
  }

  pushNow(): Promise<void> {
    if (this.#readOnly) return Promise.resolve();
    return this.#enqueue(async () => {
      await this.#push();
    });
  }

  pull(): Promise<void> {
    const hadLocal = this.#hasLocalPending();
    return this.#enqueue(() => this.#pull(hadLocal, null));
  }

  /** Upload a fresh snapshot at the last applied cursor; server prunes covered updates. */
  compactNow(): Promise<void> {
    return this.#enqueue(() => this.#compact());
  }

  dispose(): void {
    this.#disposed = true;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    clearTimeout(this.#pushTimer ?? undefined);
    clearTimeout(this.#retryTimer ?? undefined);
    clearInterval(this.#pullTimer ?? undefined);
    this.#pushTimer = null;
    this.#retryTimer = null;
    this.#pullTimer = null;
  }

  #hasLocalPending(): boolean {
    if (this.#state === null) return false;
    return this.#store.hasChangesSince(vvFromRecord(this.#state.lastPushedVV));
  }

  #waitSupported(): boolean {
    return this.#people
      ? typeof this.#api.waitForPeopleChanges === "function"
      : typeof this.#api.waitForChanges === "function";
  }

  #startWatcher(): void {
    if (this.#watching || this.#waitTimeoutMs <= 0 || !this.#waitSupported()) return;
    this.#watching = true;
    void (async () => {
      while (!this.#disposed && !this.#remoteDeleted && this.#state !== null) {
        const state = this.#state;
        try {
          const pending = this.#waitForChanges(state.cursor, this.#waitTimeoutMs);
          if (!pending) return;
          const result: WaitResult = await pending;
          if (this.#disposed) return;
          if (this.#waitError) {
            this.#waitError = undefined;
            this.#emitStatus();
          }
          if (result.deletedAt !== null) {
            this.#markRemoteDeleted();
            return;
          }
          if (result.changed || result.cursor > state.cursor) {
            await this.pull();
          }
        } catch (error) {
          if (this.#disposed) return;
          if (error instanceof SyncApiError && error.status === 404) {
            if (this.#remoteRequired) {
              this.#markRemoteDeleted();
              return;
            }
            await this.#waitDelay(250);
            continue;
          }
          this.#waitError = error instanceof Error ? error.message : String(error);
          this.#emitStatus();
          await this.#waitDelay(Math.min(Math.max(this.#retryBaseMs, 1000), 5000));
        }
      }
    })();
  }

  #waitDelay(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      (timer as { unref?: () => void }).unref?.();
    });
  }

  // ---- internals -----------------------------------------------------------

  #waitForChanges = (since: number, timeoutMs: number): Promise<WaitResult> | null => {
    if (this.#people) {
      return this.#api.waitForPeopleChanges
        ? this.#api.waitForPeopleChanges(since, timeoutMs)
        : null;
    }
    return this.#api.waitForChanges
      ? this.#api.waitForChanges(this.outlineId, since, timeoutMs)
      : null;
  };

  #putUpdate(deviceId: string, seq: number, bytes: Uint8Array): Promise<PutResult> {
    return this.#people
      ? this.#api.putPeopleUpdate(deviceId, seq, bytes)
      : this.#api.putUpdate(this.outlineId, deviceId, seq, bytes);
  }

  #getChanges(since: number, limit: number): Promise<ChangesPage> {
    return this.#people
      ? this.#api.getPeopleChanges(since, limit)
      : this.#api.getChanges(this.outlineId, since, limit);
  }

  #getSnapshot(expectedSha256: string): Promise<Uint8Array | null> {
    return this.#people
      ? this.#api.getPeopleSnapshot(expectedSha256)
      : this.#api.getSnapshot(this.outlineId, expectedSha256);
  }

  #putSnapshot(coversCursor: number, bytes: Uint8Array): Promise<PutResult> {
    return this.#people
      ? this.#api.putPeopleSnapshot(coversCursor, bytes)
      : this.#api.putSnapshot(this.outlineId, coversCursor, bytes);
  }

  #stateOrThrow(): SyncState {
    if (this.#state === null) throw new Error("sync engine is not started");
    return this.#state;
  }

  #emitStatus(): void {
    if (this.#lastStatus === null) {
      this.#lastStatus = this.status();
      this.#onStatus?.(this.#lastStatus);
      return;
    }
    const next = this.status();
    const prev = this.#lastStatus;
    if (prev.phase === next.phase && prev.pending === next.pending && prev.error === next.error) return;
    this.#lastStatus = next;
    this.#onStatus?.(next);
  }

  #markRemoteDeleted(): void {
    if (this.#remoteDeleted) return;
    this.#remoteDeleted = true;
    clearTimeout(this.#pushTimer ?? undefined);
    clearTimeout(this.#retryTimer ?? undefined);
    this.#pushTimer = null;
    this.#retryTimer = null;
    this.#onRemoteDelete?.();
  }

  #enqueue(task: () => Promise<void>): Promise<void> {
    if (this.#disposed || this.#remoteDeleted) return Promise.resolve();
    const run = this.#queue.then(async () => {
      if (this.#disposed) return;
      this.#inFlight++;
      this.#emitStatus();
      try {
        await task();
        this.#lastError = undefined;
        this.#retryAttempt = 0;
        this.#clearRetry();
      } catch (error) {
        this.#lastError = error instanceof Error ? error.message : String(error);
        this.#scheduleRetry();
      } finally {
        this.#inFlight--;
        this.#emitStatus();
      }
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  #scheduleRetry(): void {
    if (this.#retryMaxMs <= 0 || this.#retryBaseMs <= 0 || this.#disposed) return;
    this.#clearRetry();
    const delay = Math.min(this.#retryMaxMs, this.#retryBaseMs * 2 ** this.#retryAttempt);
    this.#retryAttempt++;
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      void this.syncNow();
    }, delay);
  }

  #clearRetry(): void {
    clearTimeout(this.#retryTimer ?? undefined);
    this.#retryTimer = null;
  }

  #schedulePush(): void {
    if (this.#disposed) return;
    clearTimeout(this.#pushTimer ?? undefined);
    this.#pushTimer = setTimeout(() => {
      this.#pushTimer = null;
      void this.pushNow();
    }, this.#pushDebounceMs);
  }

  async #saveState(): Promise<void> {
    await this.#stateStore.write(JSON.stringify(this.#stateOrThrow()));
  }

  /** Advance lastPushedVV over remote peers imported by pull, keeping own unpushed ops. */
  #mergeRemoteVV(): void {
    const state = this.#stateOrThrow();
    const ownPeer = String(this.#store.doc.peerId);
    const current = this.#store.versionVector().toJSON();
    for (const [peer, counter] of current) {
      const key = String(peer);
      if (key === ownPeer) continue;
      state.lastPushedVV[key] = Math.max(state.lastPushedVV[key] ?? 0, counter);
    }
  }

  async #push(): Promise<number | null> {
    if (this.#remoteDeleted || this.#readOnly) return null;
    const state = this.#stateOrThrow();
    const from = vvFromRecord(state.lastPushedVV);
    if (!this.#store.hasChangesSince(from)) return null;
    const captured = this.#localChanges;
    const seq = state.seq + 1;
    const available = this.#store.exportUpdate(from);
    // Capture the version vector that was actually exported; edits committed while
    // the upload is in flight must stay pending for the next update.
    const exportedVV = recordFromVV(this.#store.versionVector());
    const blob = frameBlob(available);
    let result;
    try {
      result = await this.#putUpdate(state.deviceId, seq, blob);
    } catch (error) {
      if (error instanceof SyncApiError && error.status === 410) {
        this.#markRemoteDeleted();
        return null;
      }
      if (error instanceof SyncApiError && error.status === 404 && this.#remoteRequired) {
        this.#markRemoteDeleted();
        return null;
      }
      throw error;
    }
    this.#ownPushCursors.add(result.cursor);

    // state.cursor intentionally does not jump to the returned cursor: another device
    // may have written updates between old cursor and this ack; pull advances contiguously.
    state.seq = Math.max(state.seq, seq);
    state.lastPushedVV = exportedVV;
    state.updatesSinceSnapshot++;
    state.bytesSinceSnapshot += blob.length;
    this.#pushedChanges = Math.max(this.#pushedChanges, captured);
    await this.#saveState();

    if (
      state.updatesSinceSnapshot >= this.#snapshotUpdates ||
      state.bytesSinceSnapshot >= this.#snapshotBytes
    ) {
      this.#compactQueued = true;
      void this.pull();
    }
    if (this.#localChanges > this.#pushedChanges) this.#schedulePush();
    return result.cursor;
  }

  async #compact(): Promise<void> {
    if (this.#remoteDeleted || this.#readOnly) return;
    const state = this.#stateOrThrow();
    const snapshot = frameBlob(this.#store.save());
    // The snapshot contains local state, but coversCursor must only cover updates this
    // client has applied from the server; own local updates beyond that are still on
    // the server as updates and are re-applied idempotently after a snapshot boot.
    try {
      await this.#putSnapshot(state.cursor, snapshot);
    } catch (error) {
      if (error instanceof SyncApiError && error.status === 410) {
        this.#markRemoteDeleted();
        return;
      }
      if (error instanceof SyncApiError && error.status === 404 && this.#remoteRequired) {
        this.#markRemoteDeleted();
        return;
      }
      throw error;
    }
    state.updatesSinceSnapshot = 0;
    state.bytesSinceSnapshot = 0;
    await this.#saveState();
  }

  async #importRemote(blobBytes: Uint8Array): Promise<void> {
    const payload = unframeBlob(blobBytes);
    this.#applyingRemote = true;
    try {
      this.#store.importUpdate(payload);
    } finally {
      this.#applyingRemote = false;
    }
  }

  async #importRemoteBatch(blobs: Uint8Array[]): Promise<void> {
    const payloads = blobs.map((blob) => unframeBlob(blob));
    this.#applyingRemote = true;
    try {
      this.#store.importUpdates(payloads);
    } finally {
      this.#applyingRemote = false;
    }
  }

  async #notifyConflict(already: boolean, localPending: boolean): Promise<boolean> {
    if (already || !localPending || !this.#onConflictMerge) return already;
    try {
      await this.#onConflictMerge();
    } catch {
      // A failed recovery checkpoint must not block applying remote CRDT updates.
    }
    return true;
  }

  async #pull(localPending = false, ownCursor: number | null = null): Promise<void> {
    if (this.#remoteDeleted) return;
    const state = this.#stateOrThrow();
    const mergeRisk = localPending || this.#ownPushCursors.size > 0;
    let conflictNotified = false;
    for (let pageCount = 0; pageCount < 10_000; pageCount++) {
      let page;
      try {
        page = await this.#getChanges(state.cursor, 200);
      } catch (error) {
        if (error instanceof SyncApiError) {
          if (error.status === 410) {
            this.#markRemoteDeleted();
            return;
          }
          if (error.status === 404) {
            if (this.#remoteRequired) this.#markRemoteDeleted();
            return;
          }
        }
        throw error;
      }
      let progressed = false;

      if (page.snapshot && page.snapshot.cursor > state.cursor) {
        conflictNotified = await this.#notifyConflict(conflictNotified, mergeRisk);
        const raw = await this.#getSnapshot(page.snapshot.sha256);
        if (raw === null) throw new Error(`snapshot download failed: ${page.snapshot.sha256}`);
        await this.#importRemote(raw);
        state.cursor = page.snapshot.cursor;
        this.#mergeRemoteVV();
        await this.#saveState();
        progressed = true;
      }

      const pending: RemoteUpdate[] = [];
      let expectedCursor = state.cursor + 1;
      for (const update of page.updates) {
        if (update.cursor <= state.cursor) continue;
        if (update.cursor !== expectedCursor) {
          throw new Error(
            `missing sync update cursor ${expectedCursor} (received ${update.cursor})`,
          );
        }
        pending.push(update);
        expectedCursor = update.cursor + 1;
      }
      for (let offset = 0; offset < pending.length; offset += PULL_IMPORT_BATCH) {
        const chunk = pending.slice(offset, offset + PULL_IMPORT_BATCH);
        const hasForeign = chunk.some(
          (update) =>
            update.cursor !== ownCursor && !this.#ownPushCursors.has(update.cursor),
        );
        if (hasForeign) {
          conflictNotified = await this.#notifyConflict(conflictNotified, mergeRisk);
        }
        const fetched = await fetchUpdateBatch(this.#api, this.outlineId, chunk, this.#people);
        // Apply the contiguous downloaded prefix even if a later fetch failed, so a
        // mid-page network error still keeps progress up to the failed cursor.
        const ready: Uint8Array[] = [];
        for (const blob of fetched.blobs) {
          if (blob === undefined) break;
          ready.push(blob);
        }
        if (ready.length > 0) {
          await this.#importRemoteBatch(ready);
          state.cursor = chunk[ready.length - 1]!.cursor;
          this.#mergeRemoteVV();
          await this.#saveState();
          progressed = true;
        }
        if (fetched.error !== null) throw fetched.error;
      }

      if (state.cursor >= page.cursor) break;
      if (!progressed) {
        throw new Error(`sync cursor did not advance (at ${state.cursor}, server ${page.cursor})`);
      }
    }
    this.#ownPushCursors.clear();
    if (this.#compactQueued) {
      this.#compactQueued = false;
      await this.#compact();
    }
  }
}
