import { lstat, mkdir, open, readFile, realpath, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ToolError } from "./errors";
import type { OpenOutlineData, OutlineStorage } from "../persistence";

export const MAX_RECORD_BYTES = 64 * 1024 * 1024;
export const MAX_SNAPSHOT_BYTES = 256 * 1024 * 1024;
export const MAX_LOG_BYTES = 512 * 1024 * 1024;
export const MAX_INDEX_BYTES = 4 * 1024 * 1024;
export const MAX_LOCK_BYTES = 64 * 1024;

const OUTLINE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const HEADER_BYTES = 8;

export function isValidOutlineId(id: string): boolean {
  return OUTLINE_ID_RE.test(id);
}

export function requireOutlineId(id: string): void {
  if (!isValidOutlineId(id)) {
    throw new ToolError("invalid_outline_id", "Outline id must be 1-64 ASCII letters, digits, '-' or '_'");
  }
}

/** Compile-time CRC32 table, same polynomial as crc32fast in Rust. */
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Frame an opaque update blob: u32 LE length | u32 LE crc32 | payload. */
export function frameRecord(payload: Uint8Array): Uint8Array {
  if (payload.length === 0 || payload.length > MAX_RECORD_BYTES) {
    throw new ToolError("invalid_argument", "record size out of range");
  }
  const out = new Uint8Array(HEADER_BYTES + payload.length);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(0, payload.length, true);
  view.setUint32(4, crc32(payload), true);
  out.set(payload, HEADER_BYTES);
  return out;
}

export interface ParsedLog {
  records: Uint8Array[];
  /** Bytes ignored after the last valid record (torn tail or garbage). */
  tailBytes: number;
}

/** Parse CRC-framed records until EOF; a truncated or corrupt record ends the log. */
export function parseLogFrames(bytes: Uint8Array): ParsedLog {
  const records: Uint8Array[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  while (pos + HEADER_BYTES <= bytes.length) {
    const len = view.getUint32(pos, true);
    const expectedCrc = view.getUint32(pos + 4, true);
    if (len === 0 || len > MAX_RECORD_BYTES) break;
    const start = pos + HEADER_BYTES;
    const end = start + len;
    if (end > bytes.length) break;
    const payload = bytes.subarray(start, end);
    if (crc32(payload) !== expectedCrc) break;
    // Copy so callers cannot retain the whole log buffer through subarrays.
    records.push(payload.slice());
    pos = end;
  }
  return { records, tailBytes: bytes.length - pos };
}

export function defaultDataDir(): string {
  if (process.env.AU_OUTLINE_DATA_DIR) return path.resolve(process.env.AU_OUTLINE_DATA_DIR);
  if (process.platform === "win32") {
    const base = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(base, "com.auoutline.app");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "com.auoutline.app");
  }
  const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(base, "com.auoutline.app");
}


/**
 * Read-only implementation of the desktop outline layout:
 * `<dataDir>/index.json` and `<dataDir>/outlines/<id>/{snap.loro,log.bin}`.
 * It validates ids, rejects symlinks/path escapes, ignores torn log tails, and
 * never touches settings, keychain data, sync state, or files outside `outlines/`.
 */
 export class FsOutlineStorage implements OutlineStorage {
  readonly dataDir: string;
  readonly outlinesDir: string;
  readonly writable: boolean;

  constructor(dataDir: string, options: { writable?: boolean } = {}) {
    this.dataDir = path.resolve(dataDir);
    this.outlinesDir = path.join(this.dataDir, "outlines");
    this.writable = options.writable === true;
  }

  #assertWritable(): void {
    if (!this.writable) throw new ToolError("read_only", "au-outline-mcp is read-only unless writes are enabled");
  }

  async #ensureRoot(): Promise<string> {
    try {
      const dataStat = await lstat(this.dataDir);
      if (dataStat.isSymbolicLink()) throw new ToolError("storage_error", "data directory must not be a symlink");
      if (!dataStat.isDirectory()) throw new ToolError("storage_error", "data path is not a directory");
    } catch (error) {
      if (error instanceof ToolError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new ToolError("storage_error", "Unable to access data directory");
      }
      await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    }
    await mkdir(this.outlinesDir, { recursive: true, mode: 0o700 });
    const stat = await lstat(this.outlinesDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new ToolError("storage_error", "outlines directory is not a safe directory");
    }
    return realpath(this.outlinesDir);
  }

  async #ensureOutlineDir(id: string): Promise<string> {
    requireOutlineId(id);
    const root = await this.#ensureRoot();
    const candidate = path.join(root, id);
    try {
      const stat = await lstat(candidate);
      if (stat.isSymbolicLink()) throw new ToolError("storage_error", "outline directory symlinks are not allowed");
      if (!stat.isDirectory()) throw new ToolError("storage_error", "outline path is not a directory");
      const real = await realpath(candidate);
      if (real !== candidate) throw new ToolError("storage_error", "outline path escapes the data directory");
      return real;
    } catch (error) {
      if (error instanceof ToolError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new ToolError("storage_error", "Unable to access outline directory");
      }
      await mkdir(candidate, { recursive: true, mode: 0o700 });
      return candidate;
    }
  }

  async #atomicWrite(file: string, data: Uint8Array | string): Promise<void> {
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const handle = await open(tmp, "w", 0o600);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await rename(tmp, file);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
  }

  async #rootReal(): Promise<string | null> {
    try {
      const dirStat = await lstat(this.outlinesDir);
      if (dirStat.isSymbolicLink()) {
        throw new ToolError("storage_error", "outlines directory must not be a symlink");
      }
      if (!dirStat.isDirectory()) {
        throw new ToolError("storage_error", "outlines path is not a directory");
      }
      return await realpath(this.outlinesDir);
    } catch (error) {
      if (error instanceof ToolError) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return null;
      throw new ToolError("storage_error", "Unable to read outlines directory");
    }
  }

  async #outlineDirReal(id: string): Promise<string | null> {
    requireOutlineId(id);
    const root = await this.#rootReal();
    if (root === null) return null;
    const candidate = path.join(root, id);
    try {
      const stat = await lstat(candidate);
      if (stat.isSymbolicLink()) throw new ToolError("storage_error", "outline directory symlinks are not allowed");
      if (!stat.isDirectory()) throw new ToolError("storage_error", "outline path is not a directory");
      const real = await realpath(candidate);
      if (real !== candidate) throw new ToolError("storage_error", "outline path escapes the data directory");
      return real;
    } catch (error) {
      if (error instanceof ToolError) throw error;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new ToolError("storage_error", "Unable to read outline directory");
    }
  }

  async #readRegularFile(dir: string, name: string, maxBytes: number): Promise<Uint8Array | null> {
    const file = path.join(dir, name);
    try {
      const stat = await lstat(file);
      if (stat.isSymbolicLink()) throw new ToolError("storage_error", `${name} must not be a symlink`);
      if (!stat.isFile()) throw new ToolError("storage_error", `${name} is not a regular file`);
      if (stat.size > maxBytes) throw new ToolError("outline_too_large", `${name} exceeds the ${maxBytes} byte limit`);
      return new Uint8Array(await readFile(file));
    } catch (error) {
      if (error instanceof ToolError) throw error;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new ToolError("storage_error", `Unable to read ${name}`);
    }
  }

  async outlineExists(id: string): Promise<boolean> {
    return (await this.#outlineDirReal(id)) !== null;
  }

  /** File stat signature used to invalidate cached stores without reading content. */
  async signature(id: string): Promise<string> {
    const dir = await this.#outlineDirReal(id);
    if (dir === null) return "missing";
    const parts: string[] = [];
    for (const name of ["snap.loro", "log.bin"]) {
      try {
        const stat = await lstat(path.join(dir, name));
        if (stat.isSymbolicLink() || !stat.isFile()) return "unsafe";
        parts.push(`${name}:${stat.size}:${stat.mtimeMs}`);
      } catch {
        parts.push(`${name}:-`);
      }
    }
    return parts.join("|");
  }

  /** Stat-only local marker check: do not read sync state contents. */
  async hasSyncState(id: string): Promise<boolean> {
    const dir = await this.#outlineDirReal(id);
    if (dir === null) return false;
    try {
      const stat = await lstat(path.join(dir, "sync.json"));
      return stat.isFile() && !stat.isSymbolicLink();
    } catch {
      return false;
    }
  }

  async open(id: string): Promise<OpenOutlineData> {
    const dir = await this.#outlineDirReal(id);
    if (dir === null) throw new ToolError("outline_not_found", `Outline not found: ${id}`);
    const snapshot = await this.#readRegularFile(dir, "snap.loro", MAX_SNAPSHOT_BYTES);
    const log = await this.#readRegularFile(dir, "log.bin", MAX_LOG_BYTES);
    const records = log ? parseLogFrames(log).records : [];
    return { snapshot, records };
  }

  async readIndex(): Promise<string | null> {
    try {
      const dirStat = await lstat(this.dataDir);
      if (dirStat.isSymbolicLink()) throw new ToolError("storage_error", "data directory must not be a symlink");
      if (!dirStat.isDirectory()) throw new ToolError("storage_error", "data path is not a directory");
    } catch (error) {
      if (error instanceof ToolError) throw error;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new ToolError("storage_error", "Unable to read data directory");
    }
    const bytes = await this.#readRegularFile(this.dataDir, "index.json", MAX_INDEX_BYTES);
    return bytes ? new TextDecoder().decode(bytes) : null;
  }

  async append(id: string, record: Uint8Array): Promise<void> {
    this.#assertWritable();
    if (record.length === 0 || record.length > MAX_RECORD_BYTES) {
      throw new ToolError("invalid_argument", "record size out of range");
    }
    const dir = await this.#ensureOutlineDir(id);
    const logPath = path.join(dir, "log.bin");
    try {
      const stat = await lstat(logPath);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new ToolError("storage_error", "log.bin must be a regular file");
    } catch (error) {
      if (error instanceof ToolError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new ToolError("storage_error", "Unable to access log.bin");
      }
    }
    const framed = frameRecord(record);
    const handle = await open(logPath, "a", 0o600);
    try {
      await handle.writeFile(framed);
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async compact(id: string, snapshot: Uint8Array): Promise<void> {
    this.#assertWritable();
    if (snapshot.length > MAX_SNAPSHOT_BYTES) {
      throw new ToolError("outline_too_large", "snapshot exceeds size limit");
    }
    const dir = await this.#ensureOutlineDir(id);
    for (const name of ["snap.loro", "log.bin"]) {
      try {
        const stat = await lstat(path.join(dir, name));
        if (stat.isSymbolicLink() || !stat.isFile()) {
          throw new ToolError("storage_error", `${name} must be a regular file`);
        }
      } catch (error) {
        if (error instanceof ToolError) throw error;
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw new ToolError("storage_error", `Unable to access ${name}`);
        }
      }
    }
    await this.#atomicWrite(path.join(dir, "snap.loro"), snapshot);
    await this.#atomicWrite(path.join(dir, "log.bin"), new Uint8Array());
  }

  async trashOutline(id: string): Promise<string> {
    this.#assertWritable();
    const dir = await this.#outlineDirReal(id);
    if (dir === null) throw new ToolError("outline_not_found", `Outline not found: ${id}`);
    const trashRoot = path.join(this.dataDir, "trash");
    await mkdir(trashRoot, { recursive: true, mode: 0o700 });
    const stat = await lstat(trashRoot);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new ToolError("storage_error", "trash directory is not a safe directory");
    }
    const name = `${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const target = path.join(trashRoot, name);
    await rename(dir, target);
    return `trash/${name}`;
  }

  async remove(id: string): Promise<void> {
    this.#assertWritable();
    await this.trashOutline(id);
  }

  async writeIndex(json: string): Promise<void> {
    this.#assertWritable();
    await this.#ensureRoot();
    const indexPath = path.join(this.dataDir, "index.json");
    try {
      const stat = await lstat(indexPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new ToolError("storage_error", "index.json must be a regular file");
      }
    } catch (error) {
      if (error instanceof ToolError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new ToolError("storage_error", "Unable to access index.json");
      }
    }
    await this.#atomicWrite(indexPath, json);
  }

  async readHistory(id: string): Promise<string | null> {
    const dir = await this.#outlineDirReal(id);
    if (dir === null) return null;
    const bytes = await this.#readRegularFile(dir, "history.json", MAX_INDEX_BYTES);
    return bytes ? new TextDecoder().decode(bytes) : null;
  }

  async writeHistory(id: string, json: string): Promise<void> {
    this.#assertWritable();
    const dir = await this.#ensureOutlineDir(id);
    const file = path.join(dir, "history.json");
    try {
      const stat = await lstat(file);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new ToolError("storage_error", "history.json must be a regular file");
    } catch (error) {
      if (error instanceof ToolError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new ToolError("storage_error", "Unable to access history.json");
      }
    }
    await this.#atomicWrite(file, json);
  }

  /** Read only the mcpAllowWrites boolean from settings.json; never expose other fields. */
  async readAllowWrites(): Promise<boolean> {
    try {
      const dataStat = await lstat(this.dataDir);
      if (dataStat.isSymbolicLink() || !dataStat.isDirectory()) return false;
      const bytes = await this.#readRegularFile(this.dataDir, "settings.json", 1024 * 1024);
      if (!bytes) return false;
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
      return (parsed as { mcpAllowWrites?: unknown }).mcpAllowWrites === true;
    } catch {
      return false;
    }
  }

  async readLock(id: string): Promise<string | null> {
    const dir = await this.#outlineDirReal(id);
    if (dir === null) return null;
    const bytes = await this.#readRegularFile(dir, "outline.lock", MAX_LOCK_BYTES);
    return bytes ? new TextDecoder().decode(bytes) : null;
  }

  async tryCreateLock(id: string, json: string): Promise<boolean> {
    this.#assertWritable();
    const dir = await this.#ensureOutlineDir(id);
    const lockPath = path.join(dir, "outline.lock");
    try {
      const handle = await open(lockPath, "wx", 0o600);
      try {
        await handle.writeFile(json);
        await handle.sync();
      } finally {
        await handle.close();
      }
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw new ToolError("storage_error", "Unable to create outline lock");
    }
  }

  async writeLock(id: string, json: string): Promise<void> {
    this.#assertWritable();
    const dir = await this.#ensureOutlineDir(id);
    const lockPath = path.join(dir, "outline.lock");
    try {
      const stat = await lstat(lockPath);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new ToolError("storage_error", "outline.lock must be a regular file");
    } catch (error) {
      if (error instanceof ToolError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new ToolError("storage_error", "Unable to access outline.lock");
      }
    }
    await this.#atomicWrite(lockPath, json);
  }

  async removeLock(id: string): Promise<void> {
    this.#assertWritable();
    const dir = await this.#outlineDirReal(id);
    if (dir === null) return;
    const lockPath = path.join(dir, "outline.lock");
    try {
      const stat = await lstat(lockPath);
      if (stat.isSymbolicLink()) throw new ToolError("storage_error", "outline.lock must not be a symlink");
      await rm(lockPath, { force: true });
    } catch (error) {
      if (error instanceof ToolError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new ToolError("storage_error", "Unable to remove outline.lock");
      }
    }
  }
}

