import { sha256Hex } from "./blob";
import { SyncApiError } from "./transport";
import type {
  ChangesPage,
  DeleteResult,
  LiveTicket,
  OutlineMember,
  PeopleDocInfo,
  PublicShareInfo,
  PutResult,
  RemoteOutline,
  RemoteSnapshot,
  RemoteUpdate,
  SyncApi,
  WaitResult,
} from "./transport";

interface StoredUpdate {
  cursor: number;
  deviceId: string;
  seq: number;
  sha256: string;
  bytes: Uint8Array;
}

interface StoredSnapshot {
  cursor: number;
  sha256: string;
  bytes: Uint8Array;
}

interface OutlineRecord {
  cursor: number;
  deletedAt: number | null;
  updates: StoredUpdate[];
  snapshot: StoredSnapshot | null;
}

export interface ApiCall {
  method: string;
  outlineId: string;
  detail?: string;
}

/** In-memory implementation of the cursor sync API for engine unit tests. */
export class MemorySyncApi implements SyncApi {
  outlines = new Map<string, OutlineRecord>();
  peopleRecord: OutlineRecord = { cursor: 0, deletedAt: null, updates: [], snapshot: null };
  calls: ApiCall[] = [];
  failPutUpdate: ((outlineId: string, deviceId: string, seq: number) => Error | null) | null = null;
  failPutSnapshot: ((outlineId: string) => Error | null) | null = null;
  failGetChanges: ((outlineId: string) => Error | null) | null = null;
  failGetUpdate: ((outlineId: string, cursor: number) => Error | null) | null = null;
  publicShares = new Map<string, Map<string, PublicShareInfo>>();
  #waiters = new Map<string, Set<() => void>>();

  #notifyWaiters(outlineId: string): void {
    for (const notify of [...(this.#waiters.get(outlineId) ?? [])]) notify();
  }

  #outline(id: string): OutlineRecord {
    let outline = this.outlines.get(id);
    if (!outline) {
      outline = { cursor: 0, deletedAt: null, updates: [], snapshot: null };
      this.outlines.set(id, outline);
    }
    return outline;
  }

  #existing(id: string): OutlineRecord {
    const outline = this.outlines.get(id);
    if (!outline) throw new SyncApiError(404, "outline not found");
    if (outline.deletedAt !== null) throw new SyncApiError(410, "outline deleted");
    return outline;
  }

  clearCalls(): void {
    this.calls = [];
  }

  async listOutlines(): Promise<RemoteOutline[]> {
    this.calls.push({ method: "listOutlines", outlineId: "" });
    return [...this.outlines.entries()]
      .map(([id, outline]) => ({
        id,
        role: "owner" as const,
        ownerId: "local",
        ownerName: "local",
        cursor: outline.cursor,
        updatedAt: 0,
        deletedAt: outline.deletedAt,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async putUpdate(outlineId: string, deviceId: string, seq: number, bytes: Uint8Array): Promise<PutResult> {
    this.calls.push({ method: "putUpdate", outlineId, detail: `${deviceId}/${seq}` });
    const failure = this.failPutUpdate?.(outlineId, deviceId, seq);
    if (failure) throw failure;
    const outline = this.#outline(outlineId);
    if (outline.deletedAt !== null) throw new SyncApiError(410, "outline deleted");
    const sha256 = await sha256Hex(bytes);
    const existing = outline.updates.find((u) => u.deviceId === deviceId && u.seq === seq);
    if (existing) {
      if (existing.sha256 !== sha256) throw new SyncApiError(409, "sequence conflict");
      return { cursor: existing.cursor, sha256, size: bytes.length };
    }
    const cursor = outline.cursor + 1;
    outline.cursor = cursor;
    outline.updates.push({ cursor, deviceId, seq, sha256, bytes: new Uint8Array(bytes) });
    this.#notifyWaiters(outlineId);
    return { cursor, sha256, size: bytes.length };
  }

  async getChanges(outlineId: string, since: number, limit = 200): Promise<ChangesPage> {
    this.calls.push({ method: "getChanges", outlineId, detail: `since=${since}` });
    const failure = this.failGetChanges?.(outlineId);
    if (failure) throw failure;
    const outline = this.#existing(outlineId);
    if (since > outline.cursor) throw new SyncApiError(409, "cursor ahead of server");
    const snap = outline.snapshot;
    const includeSnapshot = snap !== null && snap.cursor > since;
    const base = includeSnapshot ? snap.cursor : since;
    const page = outline.updates
      .filter((update) => update.cursor > base)
      .sort((a, b) => a.cursor - b.cursor)
      .slice(0, limit);
    const updates: RemoteUpdate[] = page.map((u) => ({
      cursor: u.cursor,
      sha256: u.sha256,
      size: u.bytes.length,
    }));
    const snapshot: RemoteSnapshot | null = includeSnapshot
      ? { cursor: snap.cursor, sha256: snap.sha256, size: snap.bytes.length }
      : null;
    const nextCursor = updates.length > 0 ? updates[updates.length - 1]!.cursor : base;
    return { cursor: outline.cursor, snapshot, updates, nextCursor };
  }

  async getUpdate(outlineId: string, cursor: number, expectedSha256: string): Promise<Uint8Array | null> {
    this.calls.push({ method: "getUpdate", outlineId, detail: String(cursor) });
    const failure = this.failGetUpdate?.(outlineId, cursor);
    if (failure) throw failure;
    const outline = this.outlines.get(outlineId);
    const update = outline?.updates.find((u) => u.cursor === cursor);
    if (!update) return null;
    if (update.sha256 !== expectedSha256) throw new Error("update hash mismatch");
    if ((await sha256Hex(update.bytes)) !== expectedSha256) throw new Error("update hash mismatch");
    return new Uint8Array(update.bytes);
  }

  async getUpdates(outlineId: string, updates: readonly RemoteUpdate[]): Promise<Uint8Array[]> {
    this.calls.push({
      method: "getUpdates",
      outlineId,
      detail: `${updates[0]?.cursor ?? 0}-${updates[updates.length - 1]?.cursor ?? 0}`,
    });
    return this.#getUpdateBatch(this.#existing(outlineId), outlineId, updates);
  }

  async #getUpdateBatch(
    record: OutlineRecord,
    outlineId: string,
    updates: readonly RemoteUpdate[],
  ): Promise<Uint8Array[]> {
    const blobs: Uint8Array[] = [];
    for (const meta of updates) {
      const failure = this.failGetUpdate?.(outlineId, meta.cursor);
      if (failure) throw failure;
      const update = record.updates.find((u) => u.cursor === meta.cursor);
      if (!update) throw new SyncApiError(404, "update not found");
      if (update.sha256 !== meta.sha256 || (await sha256Hex(update.bytes)) !== meta.sha256) {
        throw new Error("update hash mismatch");
      }
      blobs.push(new Uint8Array(update.bytes));
    }
    return blobs;
  }

  async getSnapshot(outlineId: string, expectedSha256: string): Promise<Uint8Array | null> {
    this.calls.push({ method: "getSnapshot", outlineId });
    const snapshot = this.outlines.get(outlineId)?.snapshot;
    if (!snapshot) return null;
    if ((await sha256Hex(snapshot.bytes)) !== expectedSha256) {
      throw new Error("snapshot hash mismatch");
    }
    return new Uint8Array(snapshot.bytes);
  }

  async putSnapshot(outlineId: string, coversCursor: number, bytes: Uint8Array): Promise<PutResult> {
    this.calls.push({ method: "putSnapshot", outlineId, detail: `covers=${coversCursor}` });
    const failure = this.failPutSnapshot?.(outlineId);
    if (failure) throw failure;
    const outline = this.#existing(outlineId);
    if (coversCursor > outline.cursor) throw new SyncApiError(400, "coversCursor exceeds server cursor");
    const sha256 = await sha256Hex(bytes);
    if (outline.snapshot && outline.snapshot.cursor >= coversCursor) {
      return {
        cursor: outline.snapshot.cursor,
        sha256: outline.snapshot.sha256,
        size: outline.snapshot.bytes.length,
      };
    }
    outline.snapshot = { cursor: coversCursor, sha256, bytes: new Uint8Array(bytes) };
    outline.updates = outline.updates.filter((update) => update.cursor > coversCursor);
    return { cursor: coversCursor, sha256, size: bytes.length };
  }

  async listMembers(outlineId: string): Promise<OutlineMember[]> {
    this.calls.push({ method: "listMembers", outlineId });
    return [{ userId: "local", username: "local", role: "owner", addedAt: 0 }];
  }

  async addMember(): Promise<OutlineMember> {
    throw new SyncApiError(403, "sharing is not supported by the in-memory test API");
  }

  async updateMember(): Promise<OutlineMember> {
    throw new SyncApiError(403, "sharing is not supported by the in-memory test API");
  }

  async removeMember(): Promise<void> {
    throw new SyncApiError(403, "sharing is not supported by the in-memory test API");
  }

  async createLiveTicket(outlineId: string): Promise<LiveTicket> {
    this.calls.push({ method: "createLiveTicket", outlineId });
    return { ticket: "test-ticket", expiresAt: Date.now() + 30_000, role: "owner" };
  }

  async listPublicShares(outlineId: string): Promise<PublicShareInfo[]> {
    this.calls.push({ method: "listPublicShares", outlineId });
    return [...(this.publicShares.get(outlineId)?.values() ?? [])];
  }

  async putPublicShare(outlineId: string, nodeId: string, payload: Uint8Array): Promise<PublicShareInfo> {
    this.calls.push({ method: "putPublicShare", outlineId, detail: `${nodeId}:${payload.length}` });
    let shares = this.publicShares.get(outlineId);
    if (!shares) {
      shares = new Map();
      this.publicShares.set(outlineId, shares);
    }
    const existing = shares.get(nodeId);
    const info: PublicShareInfo = {
      nodeId,
      token: existing?.token ?? `testshare${nodeId}`.replace(/[^A-Za-z0-9_-]/g, "_"),
      updatedAt: Date.now(),
    };
    shares.set(nodeId, info);
    return info;
  }

  async deletePublicShare(outlineId: string, nodeId: string): Promise<void> {
    this.calls.push({ method: "deletePublicShare", outlineId, detail: nodeId });
    this.publicShares.get(outlineId)?.delete(nodeId);
  }

  async ensurePeople(): Promise<PeopleDocInfo> {
    this.calls.push({ method: "ensurePeople", outlineId: "people" });
    return { id: "people", cursor: this.peopleRecord.cursor, createdAt: 0, updatedAt: 0 };
  }

  async putPeopleUpdate(deviceId: string, seq: number, bytes: Uint8Array): Promise<PutResult> {
    this.calls.push({ method: "putPeopleUpdate", outlineId: "people", detail: `${deviceId}/${seq}` });
    const failure = this.failPutUpdate?.("people", deviceId, seq);
    if (failure) throw failure;
    const sha256 = await sha256Hex(bytes);
    const existing = this.peopleRecord.updates.find((u) => u.deviceId === deviceId && u.seq === seq);
    if (existing) {
      if (existing.sha256 !== sha256) throw new SyncApiError(409, "sequence conflict");
      return { cursor: existing.cursor, sha256, size: bytes.length };
    }
    const cursor = this.peopleRecord.cursor + 1;
    this.peopleRecord.cursor = cursor;
    this.peopleRecord.updates.push({ cursor, deviceId, seq, sha256, bytes: new Uint8Array(bytes) });
    this.#notifyWaiters("people");
    return { cursor, sha256, size: bytes.length };
  }

  async getPeopleChanges(since: number, limit = 200): Promise<ChangesPage> {
    this.calls.push({ method: "getPeopleChanges", outlineId: "people", detail: `since=${since}` });
    const failure = this.failGetChanges?.("people");
    if (failure) throw failure;
    const record = this.peopleRecord;
    if (since > record.cursor) throw new SyncApiError(409, "cursor ahead of server");
    const snap = record.snapshot;
    const includeSnapshot = snap !== null && snap.cursor > since;
    const base = includeSnapshot ? snap.cursor : since;
    const page = record.updates
      .filter((update) => update.cursor > base)
      .sort((a, b) => a.cursor - b.cursor)
      .slice(0, limit);
    const updates: RemoteUpdate[] = page.map((u) => ({
      cursor: u.cursor,
      sha256: u.sha256,
      size: u.bytes.length,
    }));
    const snapshot: RemoteSnapshot | null = includeSnapshot
      ? { cursor: snap.cursor, sha256: snap.sha256, size: snap.bytes.length }
      : null;
    const nextCursor = updates.length > 0 ? updates[updates.length - 1]!.cursor : base;
    return { cursor: record.cursor, snapshot, updates, nextCursor };
  }

  async getPeopleUpdate(cursor: number, expectedSha256: string): Promise<Uint8Array | null> {
    this.calls.push({ method: "getPeopleUpdate", outlineId: "people", detail: String(cursor) });
    const failure = this.failGetUpdate?.("people", cursor);
    if (failure) throw failure;
    const update = this.peopleRecord.updates.find((u) => u.cursor === cursor);
    if (!update) return null;
    if (update.sha256 !== expectedSha256) throw new Error("update hash mismatch");
    if ((await sha256Hex(update.bytes)) !== expectedSha256) throw new Error("update hash mismatch");
    return new Uint8Array(update.bytes);
  }

  async getPeopleUpdates(updates: readonly RemoteUpdate[]): Promise<Uint8Array[]> {
    this.calls.push({
      method: "getPeopleUpdates",
      outlineId: "people",
      detail: `${updates[0]?.cursor ?? 0}-${updates[updates.length - 1]?.cursor ?? 0}`,
    });
    return this.#getUpdateBatch(this.peopleRecord, "people", updates);
  }

  async getPeopleSnapshot(expectedSha256: string): Promise<Uint8Array | null> {
    this.calls.push({ method: "getPeopleSnapshot", outlineId: "people" });
    const snapshot = this.peopleRecord.snapshot;
    if (!snapshot) return null;
    if ((await sha256Hex(snapshot.bytes)) !== expectedSha256) {
      throw new Error("snapshot hash mismatch");
    }
    return new Uint8Array(snapshot.bytes);
  }

  async putPeopleSnapshot(coversCursor: number, bytes: Uint8Array): Promise<PutResult> {
    this.calls.push({ method: "putPeopleSnapshot", outlineId: "people", detail: `covers=${coversCursor}` });
    const failure = this.failPutSnapshot?.("people");
    if (failure) throw failure;
    if (coversCursor > this.peopleRecord.cursor) {
      throw new SyncApiError(400, "coversCursor exceeds server cursor");
    }
    const sha256 = await sha256Hex(bytes);
    const existing = this.peopleRecord.snapshot;
    if (existing && existing.cursor >= coversCursor) {
      return {
        cursor: existing.cursor,
        sha256: existing.sha256,
        size: existing.bytes.length,
      };
    }
    this.peopleRecord.snapshot = { cursor: coversCursor, sha256, bytes: new Uint8Array(bytes) };
    this.peopleRecord.updates = this.peopleRecord.updates.filter((u) => u.cursor > coversCursor);
    return { cursor: coversCursor, sha256, size: bytes.length };
  }

  async waitForPeopleChanges(since: number, timeoutMs: number): Promise<WaitResult> {
    this.calls.push({ method: "waitForPeopleChanges", outlineId: "people", detail: `since=${since}` });
    if (this.peopleRecord.cursor > since) {
      return { cursor: this.peopleRecord.cursor, deletedAt: null, changed: true };
    }
    const { promise, resolve } = Promise.withResolvers<WaitResult>();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const set = this.#waiters.get("people");
      if (set) {
        set.delete(check);
        if (set.size === 0) this.#waiters.delete("people");
      }
      const cursor = this.peopleRecord.cursor;
      resolve({ cursor, deletedAt: null, changed: cursor > since });
    };
    const check = () => finish();
    const timer = setTimeout(finish, Math.max(0, timeoutMs));
    let set = this.#waiters.get("people");
    if (!set) {
      set = new Set();
      this.#waiters.set("people", set);
    }
    set.add(check);
    return promise;
  }

  async deleteOutline(outlineId: string): Promise<DeleteResult> {
    this.calls.push({ method: "deleteOutline", outlineId });
    const outline = this.outlines.get(outlineId);
    if (!outline) return { deleted: false, deletedAt: null };
    if (outline.deletedAt === null) outline.deletedAt = Date.now();
    this.#notifyWaiters(outlineId);
    return { deleted: true, deletedAt: outline.deletedAt };
  }

  async waitForChanges(outlineId: string, since: number, timeoutMs: number): Promise<WaitResult> {
    this.calls.push({ method: "waitForChanges", outlineId, detail: `since=${since}` });
    const existing = this.outlines.get(outlineId);
    if (!existing) throw new SyncApiError(404, "outline not found");
    if (existing.cursor > since || existing.deletedAt !== null) {
      return { cursor: existing.cursor, deletedAt: existing.deletedAt, changed: true };
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const set = this.#waiters.get(outlineId);
        if (set) {
          set.delete(check);
          if (set.size === 0) this.#waiters.delete(outlineId);
        }
        const outline = this.outlines.get(outlineId);
        const cursor = outline?.cursor ?? since;
        const deletedAt = outline?.deletedAt ?? null;
        resolve({ cursor, deletedAt, changed: cursor > since || deletedAt !== null });
      };
      const check = () => finish();
      const timer = setTimeout(finish, Math.max(0, timeoutMs));
      let set = this.#waiters.get(outlineId);
      if (!set) {
        set = new Set();
        this.#waiters.set(outlineId, set);
      }
      set.add(check);
    });
  }
}
