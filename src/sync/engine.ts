import { VersionVector } from "loro-crdt";
import type { OutlineStore } from "../store/outlineStore";
import { frameBlob, sha256Hex, unframeBlob, utf8Decode, utf8Encode } from "./blob";
import type { RemoteGetResult, SyncEndpoint } from "./transport";

export interface SyncStateStore {
  read(): Promise<string | null>;
  write(json: string): Promise<void>;
}

export interface SyncState {
  version: 1;
  deviceId: string;
  seq: number;
  lastPushedVV: Record<string, number>;
  frontier: Record<string, number>;
  snapshot: { file: string; covers: Record<string, number>; etag: string | null } | null;
  indexEtags: Record<string, string>;
  indexSeqs: Record<string, number>;
  shardsSinceSnapshot: number;
  bytesSinceSnapshot: number;
}

export function defaultSyncState(deviceId: string): SyncState {
  return {
    version: 1,
    deviceId,
    seq: 0,
    lastPushedVV: {},
    frontier: {},
    snapshot: null,
    indexEtags: {},
    indexSeqs: {},
    shardsSinceSnapshot: 0,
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
  if (obj.version !== 1) throw new Error("sync state is corrupt: version");
  const deviceId = typeof obj.deviceId === "string" && obj.deviceId ? obj.deviceId : fallbackDeviceId;
  const seq = typeof obj.seq === "number" && Number.isInteger(obj.seq) && obj.seq >= 0 ? obj.seq : 0;
  const snapshotRaw = obj.snapshot;
  let snapshot: SyncState["snapshot"] = null;
  if (snapshotRaw !== null && snapshotRaw !== undefined) {
    if (typeof snapshotRaw !== "object") throw new Error("sync state is corrupt: snapshot");
    const snap = snapshotRaw as Record<string, unknown>;
    if (typeof snap.file !== "string") throw new Error("sync state is corrupt: snapshot.file");
    snapshot = {
      file: snap.file,
      covers: numberRecord(snap.covers, "snapshot.covers"),
      etag: typeof snap.etag === "string" ? snap.etag : null,
    };
  }
  const indexEtagsRaw = obj.indexEtags;
  const indexEtags: Record<string, string> = {};
  if (indexEtagsRaw !== undefined) {
    if (typeof indexEtagsRaw !== "object" || indexEtagsRaw === null || Array.isArray(indexEtagsRaw)) {
      throw new Error("sync state is corrupt: indexEtags");
    }
    for (const [key, value] of Object.entries(indexEtagsRaw)) {
      if (typeof value !== "string") throw new Error("sync state is corrupt: indexEtags");
      indexEtags[key] = value;
    }
  }
  const indexSeqs = numberRecord(obj.indexSeqs, "indexSeqs");
  const shardsSinceSnapshot =
    typeof obj.shardsSinceSnapshot === "number" && obj.shardsSinceSnapshot >= 0
      ? Math.floor(obj.shardsSinceSnapshot)
      : 0;
  const bytesSinceSnapshot =
    typeof obj.bytesSinceSnapshot === "number" && obj.bytesSinceSnapshot >= 0
      ? Math.floor(obj.bytesSinceSnapshot)
      : 0;
  return {
    version: 1,
    deviceId,
    seq,
    lastPushedVV: numberRecord(obj.lastPushedVV, "lastPushedVV"),
    frontier: numberRecord(obj.frontier, "frontier"),
    snapshot,
    indexEtags,
    indexSeqs,
    shardsSinceSnapshot,
    bytesSinceSnapshot,
  };
}

export type SyncPhase = "syncing" | "synced" | "pending" | "offline";

export interface SyncStatus {
  phase: SyncPhase;
  pending: number;
  error?: string;
}

export interface PruneResult {
  deletedShards: number;
  deletedSnapshots: number;
  blockedBy: string | null;
}

export interface SyncEngineOptions {
  outlineId: string;
  deviceId: string;
  store: OutlineStore;
  endpoint: SyncEndpoint;
  stateStore: SyncStateStore;
  /** Debounce for auto-push after local edits. */
  pushDebounceMs?: number;
  /** Auto pull interval while the engine is alive; 0 disables. */
  pullIntervalMs?: number;
  /** Retry backoff after a sync error; retryMaxMs 0 disables automatic retries. */
  retryBaseMs?: number;
  retryMaxMs?: number;
  snapshotShards?: number;
  snapshotBytes?: number;
  onStatus?: (status: SyncStatus) => void;
}

const SNAPSHOT_FILE_RE = /^snap\/[0-9a-f]{64}\.bin$/;

interface SnapshotInfo {
  file: string;
  covers: Record<string, number>;
}

function parseSnapshotInfo(bytes: Uint8Array | undefined): SnapshotInfo {
  if (!bytes) throw new Error("snapshot.json is empty");
  let data: unknown;
  try {
    data = JSON.parse(utf8Decode(bytes));
  } catch {
    throw new Error("snapshot.json is not valid JSON");
  }
  if (typeof data !== "object" || data === null) throw new Error("snapshot.json has invalid shape");
  const obj = data as Record<string, unknown>;
  if (typeof obj.file !== "string" || !SNAPSHOT_FILE_RE.test(obj.file)) {
    throw new Error("snapshot.json has an invalid file name");
  }
  if (typeof obj.covers !== "object" || obj.covers === null || Array.isArray(obj.covers)) {
    throw new Error("snapshot.json has invalid covers");
  }
  const covers: Record<string, number> = {};
  for (const [dev, seq] of Object.entries(obj.covers)) {
    if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 0) {
      throw new Error("snapshot.json has invalid covers");
    }
    covers[dev] = seq;
  }
  return { file: obj.file, covers };
}

function parseIndexSeq(bytes: Uint8Array | undefined): number {
  if (!bytes) throw new Error("device index is empty");
  let data: unknown;
  try {
    data = JSON.parse(utf8Decode(bytes));
  } catch {
    throw new Error("device index is not valid JSON");
  }
  const seq = (data as { seq?: unknown } | null)?.seq;
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 0) {
    throw new Error("device index has an invalid seq");
  }
  return seq;
}

function vvFromRecord(record: Record<string, number>): VersionVector {
  // Peer ids are written as decimal strings by Loro's VersionVector JSON form.
  return VersionVector.parseJSON(
    new Map(Object.entries(record)) as Map<`${number}`, number>,
  );
}

function recordFromVV(vv: VersionVector): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [peer, counter] of vv.toJSON()) out[String(peer)] = counter;
  return out;
}

/** Delete all remote objects for an outline; falls back to listing/deleting when the endpoint lacks bulk delete. */
export async function deleteRemoteOutline(endpoint: SyncEndpoint, outlineId: string): Promise<number> {
  if (endpoint.deleteOutline) return endpoint.deleteOutline(outlineId);
  const entries = await endpoint.list(`o/${outlineId}/`);
  let deleted = 0;
  for (const entry of entries) {
    await endpoint.delete(entry.key);
    deleted++;
  }
  return deleted;
}

/** Remote outline ids present on the server (keys under o/). */
export async function listRemoteOutlineIds(endpoint: SyncEndpoint): Promise<string[]> {
  const entries = await endpoint.list("o/");
  const ids = new Set<string>();
  for (const entry of entries) {
    const match = /^o\/([A-Za-z0-9_-]{1,64})\//.exec(entry.key);
    if (match) ids.add(match[1]!);
  }
  return [...ids].sort();
}

/**
 * One outline's sync loop: push local commits as device shards, pull remote
 * shards + snapshots into the live store. All operations are serialised.
 */
export class OutlineSyncEngine {
  readonly outlineId: string;
  readonly #store: OutlineStore;
  readonly #endpoint: SyncEndpoint;
  readonly #stateStore: SyncStateStore;
  readonly #pushDebounceMs: number;
  readonly #pullIntervalMs: number;
  readonly #retryBaseMs: number;
  readonly #retryMaxMs: number;
  readonly #snapshotShards: number;
  readonly #snapshotBytes: number;
  readonly #onStatus: ((status: SyncStatus) => void) | undefined;
  readonly #fallbackDeviceId: string;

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
  #lastStatus: SyncStatus | null = null;

  constructor(opts: SyncEngineOptions) {
    this.outlineId = opts.outlineId;
    this.#store = opts.store;
    this.#endpoint = opts.endpoint;
    this.#stateStore = opts.stateStore;
    this.#pushDebounceMs = opts.pushDebounceMs ?? 2000;
    this.#pullIntervalMs = opts.pullIntervalMs ?? 20_000;
    this.#retryBaseMs = opts.retryBaseMs ?? 1000;
    this.#retryMaxMs = opts.retryMaxMs ?? 60_000;
    this.#snapshotShards = opts.snapshotShards ?? 512;
    this.#snapshotBytes = opts.snapshotBytes ?? 2 * 1024 * 1024;
    this.#onStatus = opts.onStatus;
    this.#fallbackDeviceId = opts.deviceId;
  }

  /** Load persisted sync state, subscribe to local edits and start timers. */
  async start(): Promise<void> {
    if (this.#state !== null) return;
    const raw = await this.#stateStore.read();
    const state =
      raw === null ? defaultSyncState(this.#fallbackDeviceId) : parseSyncState(raw, this.#fallbackDeviceId);
    this.#state = state;
    if (this.#store.hasChangesSince(vvFromRecord(state.lastPushedVV))) {
      this.#localChanges = 1;
      this.#pushedChanges = 0;
    }
    this.#unsubscribe = this.#store.subscribe(() => {
      if (this.#applyingRemote) return;
      this.#localChanges++;
      this.#schedulePush();
      this.#emitStatus();
    });
    if (this.#pullIntervalMs > 0) {
      this.#pullTimer = setInterval(() => {
        void this.pull();
      }, this.#pullIntervalMs);
    }
    this.#emitStatus();
  }

  status(): SyncStatus {
    const pending = Math.max(0, this.#localChanges - this.#pushedChanges);
    if (this.#lastError) {
      return { phase: "offline", pending, error: this.#lastError };
    }
    if (this.#inFlight > 0) return { phase: "syncing", pending };
    if (pending > 0) return { phase: "pending", pending };
    return { phase: "synced", pending: 0 };
  }

  /** Push local changes then pull remote changes, in one serialised step. */
  syncNow(): Promise<void> {
    this.#clearRetry();
    return this.#enqueue(async () => {
      await this.#push();
      await this.#pull();
    });
  }

  pushNow(): Promise<void> {
    return this.#enqueue(() => this.#push());
  }

  pull(): Promise<void> {
    return this.#enqueue(() => this.#pull());
  }

  /**
   * Delete device shards already covered by the current snapshot and superseded
   * snapshots. Aborts without deleting anything if any known device index is ahead
   * of the snapshot frontier.
   */
  async pruneRemote(): Promise<PruneResult> {
    const result: PruneResult = { deletedShards: 0, deletedSnapshots: 0, blockedBy: null };
    await this.#enqueue(async () => {
      const pruned = await this.#prune();
      Object.assign(result, pruned);
    });
    return result;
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

  // ---- internals -----------------------------------------------------------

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

  #enqueue(task: () => Promise<void>): Promise<void> {
    if (this.#disposed) return Promise.resolve();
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

  async #push(): Promise<void> {
    const state = this.#stateOrThrow();
    const from = vvFromRecord(state.lastPushedVV);
    if (!this.#store.hasChangesSince(from)) return;
    const captured = this.#localChanges;
    const seq = state.seq + 1;
    const available = this.#store.exportUpdate(from);
    // Capture the version vector that was actually exported; edits committed while
    // the uploads are in flight must stay pending for the next shard.
    const exportedVV = recordFromVV(this.#store.versionVector());
    const blob = frameBlob(available);
    const devBase = `o/${this.outlineId}/dev/${state.deviceId}`;
    await this.#endpoint.put(`${devBase}/${seq}.bin`, blob);
    const indexBlob = utf8Encode(JSON.stringify({ seq }));
    const indexRes = await this.#endpoint.put(`${devBase}/index.json`, indexBlob);
    if (indexRes.etag) state.indexEtags[state.deviceId] = indexRes.etag;
    else delete state.indexEtags[state.deviceId];

    state.seq = seq;
    state.indexSeqs[state.deviceId] = seq;
    state.frontier[state.deviceId] = Math.max(state.frontier[state.deviceId] ?? 0, seq);
    state.lastPushedVV = exportedVV;
    state.shardsSinceSnapshot++;
    state.bytesSinceSnapshot += blob.length;
    this.#pushedChanges = Math.max(this.#pushedChanges, captured);
    await this.#saveState();

    if (state.shardsSinceSnapshot >= this.#snapshotShards || state.bytesSinceSnapshot >= this.#snapshotBytes) {
      await this.#compact();
    }
    if (this.#localChanges > this.#pushedChanges) this.#schedulePush();
  }

  async #compact(): Promise<void> {
    const state = this.#stateOrThrow();
    const snapshot = frameBlob(this.#store.save());
    const hash = await sha256Hex(snapshot);
    const file = `snap/${hash}.bin`;
    await this.#endpoint.put(`o/${this.outlineId}/${file}`, snapshot);
    const covers: Record<string, number> = { ...state.frontier };
    covers[state.deviceId] = Math.max(covers[state.deviceId] ?? 0, state.seq);
    const info = utf8Encode(JSON.stringify({ file, covers }));
    const res = await this.#endpoint.put(`o/${this.outlineId}/snapshot.json`, info);
    state.snapshot = { file, covers, etag: res.etag ?? null };
    state.shardsSinceSnapshot = 0;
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

  async #prune(): Promise<PruneResult> {
    const result: PruneResult = { deletedShards: 0, deletedSnapshots: 0, blockedBy: null };
    const base = `o/${this.outlineId}`;
    const snapRes = await this.#endpoint.get(`${base}/snapshot.json`);
    if (snapRes.status !== 200 || !snapRes.body) return result;
    const info = parseSnapshotInfo(snapRes.body);
    const entries = await this.#endpoint.list(`${base}/dev/`);
    const devPrefix = `${base}/dev/`;
    const devices = new Set<string>();
    for (const entry of entries) {
      if (!entry.key.startsWith(devPrefix)) continue;
      const parts = entry.key.slice(devPrefix.length).split("/");
      if (parts.length === 2 && parts[1] === "index.json" && parts[0]) devices.add(parts[0]);
    }
    for (const device of [...devices].sort()) {
      const indexRes = await this.#endpoint.get(`${base}/dev/${device}/index.json`);
      if (indexRes.status === 404) continue;
      if (indexRes.status !== 200 || !indexRes.body) {
        throw new Error(`device index download failed: ${device}`);
      }
      const seq = parseIndexSeq(indexRes.body);
      if (seq > (info.covers[device] ?? 0)) {
        result.blockedBy = device;
        return result;
      }
    }
    for (const entry of entries) {
      if (!entry.key.startsWith(devPrefix)) continue;
      const parts = entry.key.slice(devPrefix.length).split("/");
      if (parts.length !== 2 || !parts[0] || !/^\d+\.bin$/.test(parts[1]!)) continue;
      const device = parts[0];
      const seq = Number(parts[1]!.slice(0, -".bin".length));
      if (seq > 0 && seq <= (info.covers[device] ?? 0)) {
        await this.#endpoint.delete(entry.key);
        result.deletedShards++;
      }
    }
    const snapPrefix = `${base}/snap/`;
    const currentKey = `${base}/${info.file}`;
    const snapEntries = await this.#endpoint.list(snapPrefix);
    for (const entry of snapEntries) {
      if (!entry.key.startsWith(snapPrefix) || entry.key === currentKey) continue;
      await this.#endpoint.delete(entry.key);
      result.deletedSnapshots++;
    }
    return result;
  }

  async #pull(): Promise<void> {
    const state = this.#stateOrThrow();
    const base = `o/${this.outlineId}`;

    // 1. Snapshot pointer (conditional).
    const snapRes: RemoteGetResult = await this.#endpoint.get(
      `${base}/snapshot.json`,
      state.snapshot?.etag ?? undefined,
    );
    if (snapRes.status === 200) {
      const info = parseSnapshotInfo(snapRes.body);
      const etag = snapRes.etag ?? null;
      if (!state.snapshot || state.snapshot.file !== info.file) {
        const fileRes = await this.#endpoint.get(`${base}/${info.file}`);
        if (fileRes.status !== 200 || !fileRes.body) {
          throw new Error(`snapshot download failed: ${info.file}`);
        }
        const expectedHash = info.file.slice("snap/".length, -".bin".length);
        if ((await sha256Hex(fileRes.body)) !== expectedHash) {
          throw new Error(`snapshot hash mismatch: ${info.file}`);
        }
        await this.#importRemote(fileRes.body);
        state.snapshot = { file: info.file, covers: info.covers, etag };
        for (const [dev, seq] of Object.entries(info.covers)) {
          state.frontier[dev] = Math.max(state.frontier[dev] ?? 0, seq);
        }
        this.#mergeRemoteVV();
        await this.#saveState();
      } else {
        let changed = false;
        for (const [dev, seq] of Object.entries(info.covers)) {
          if ((state.frontier[dev] ?? 0) < seq) {
            state.frontier[dev] = seq;
            changed = true;
          }
        }
        if (etag !== state.snapshot.etag) {
          state.snapshot.etag = etag;
          changed = true;
        }
        if (changed) await this.#saveState();
      }
    }

    // 2. Device indices and missing shards.
    const entries = await this.#endpoint.list(`${base}/dev/`);
    const devPrefix = `${base}/dev/`;
    const devices = new Set<string>();
    for (const entry of entries) {
      if (!entry.key.startsWith(devPrefix)) continue;
      const parts = entry.key.slice(devPrefix.length).split("/");
      if (parts.length === 2 && parts[1] === "index.json" && parts[0]) devices.add(parts[0]);
    }

    for (const device of [...devices].sort()) {
      const indexKey = `${base}/dev/${device}/index.json`;
      // Only trust a cached index ETag when everything it announced is applied;
      // after a partial pull the missing chunks must be retried.
      const caughtUp = (state.frontier[device] ?? 0) >= (state.indexSeqs[device] ?? 0);
      const indexRes = await this.#endpoint.get(
        indexKey,
        caughtUp ? state.indexEtags[device] : undefined,
      );
      if (indexRes.status === 304) continue;
      if (indexRes.status !== 200) {
        throw new Error(`device index download failed: ${device}`);
      }
      const seq = parseIndexSeq(indexRes.body);
      state.indexSeqs[device] = seq;
      if (indexRes.etag) state.indexEtags[device] = indexRes.etag;
      const have = state.frontier[device] ?? 0;
      for (let s = have + 1; s <= seq; s++) {
        const chunkRes = await this.#endpoint.get(`${base}/dev/${device}/${s}.bin`);
        if (chunkRes.status !== 200 || !chunkRes.body) {
          throw new Error(`missing sync chunk ${device}/${s}`);
        }
        await this.#importRemote(chunkRes.body);
        state.frontier[device] = s;
        // Persist per chunk so a later failure does not re-apply earlier shards next run.
        this.#mergeRemoteVV();
        await this.#saveState();
      }
      if (seq <= have && indexRes.etag) {
        await this.#saveState();
      }
    }
  }
}
