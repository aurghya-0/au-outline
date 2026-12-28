import { randomUUID } from "node:crypto";
import { WriteError } from "./codes";
import type { FsOutlineStorage } from "./fsStorage";

export const LOCK_LEASE_MS = 30_000;

export interface OutlineLockFile {
  version: 1;
  outlineId: string;
  owner: "app" | "sidecar";
  pid: number;
  token: string;
  acquiredAt: number;
  heartbeatAt: number;
  expiresAt: number;
}

export function parseOutlineLock(raw: string | null): OutlineLockFile | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as Partial<OutlineLockFile>;
    if (
      data.version !== 1 ||
      typeof data.outlineId !== "string" ||
      (data.owner !== "app" && data.owner !== "sidecar") ||
      typeof data.pid !== "number" ||
      typeof data.token !== "string" ||
      typeof data.acquiredAt !== "number" ||
      typeof data.heartbeatAt !== "number" ||
      typeof data.expiresAt !== "number"
    ) {
      return null;
    }
    return data as OutlineLockFile;
  } catch {
    return null;
  }
}

export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // EPERM means the process exists but belongs to another user/session.
    return code === "EPERM";
  }
}

export function isLockStale(lock: OutlineLockFile, now = Date.now()): boolean {
  if (lock.expiresAt <= now) return true;
  if (lock.pid === process.pid) return false;
  return !processAlive(lock.pid);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class AcquiredLock {
  readonly lock: OutlineLockFile;
  readonly #storage: FsOutlineStorage;

  constructor(storage: FsOutlineStorage, lock: OutlineLockFile) {
    this.#storage = storage;
    this.lock = lock;
  }

  heartbeat(now = Date.now()): Promise<void> {
    this.lock.heartbeatAt = now;
    this.lock.expiresAt = now + LOCK_LEASE_MS;
    return this.#storage.writeLock(this.lock.outlineId, JSON.stringify(this.lock));
  }

  async release(): Promise<void> {
    try {
      const current = parseOutlineLock(await this.#storage.readLock(this.lock.outlineId));
      if (current && current.token === this.lock.token) {
        await this.#storage.removeLock(this.lock.outlineId);
      }
    } catch {
      // A failed release leaves a lock that expires; never mask the operation result.
    }
  }
}

/** Acquire an exclusive lock, recovering locks whose owner died or lease expired. */
export async function acquireOutlineLock(
  storage: FsOutlineStorage,
  outlineId: string,
  owner: "app" | "sidecar",
  options: { ttlMs?: number; waitMs?: number; now?: () => number } = {},
): Promise<AcquiredLock> {
  const ttl = options.ttlMs ?? LOCK_LEASE_MS;
  const waitMs = options.waitMs ?? 0;
  const nowFn = options.now ?? Date.now;
  const deadline = nowFn() + waitMs;
  for (;;) {
    const now = nowFn();
    const lock: OutlineLockFile = {
      version: 1,
      outlineId,
      owner,
      pid: process.pid,
      token: randomUUID(),
      acquiredAt: now,
      heartbeatAt: now,
      expiresAt: now + ttl,
    };
    if (await storage.tryCreateLock(outlineId, JSON.stringify(lock))) {
      return new AcquiredLock(storage, lock);
    }
    const existing = parseOutlineLock(await storage.readLock(outlineId));
    if (existing && isLockStale(existing, now)) {
      await storage.removeLock(outlineId);
      continue;
    }
    if (nowFn() < deadline) {
      await sleep(50);
      continue;
    }
    if (existing) {
      throw new WriteError("outline_in_use", `Outline is in use by ${existing.owner} (pid ${existing.pid})`, {
        owner: existing.owner,
        pid: existing.pid,
      });
    }
    throw new WriteError("outline_in_use", "Outline is locked by another process");
  }
}
