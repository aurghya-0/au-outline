import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { parseHistory, recordHistoryFrontiers, frontiersOfStore } from "../history";
import { newId } from "../model/id";
import { readIndex } from "../persistence";
import type { OutlineIndexFile } from "../persistence";
import { openStore } from "../persistence";
import { OutlineStore } from "../store/outlineStore";
import { appendAudit } from "./audit";
import type { AuditClient } from "./audit";
import { callBridge, readBridgeFile } from "./bridgeClient";
import { WriteError } from "./codes";
import { FsOutlineStorage, isValidOutlineId } from "./fsStorage";
import { acquireOutlineLock, isLockStale, parseOutlineLock } from "./lock";
import type { AcquiredLock } from "./lock";
import {
  applyEdit,
  applyEdits,
  changedBetween,
  checkExpectedVersion,
  frontierOf,
  parseExpectedVersion,
  previewEdits,
  validateBatch,
} from "./operations";
import type { Frontier, OutlineEdit } from "./operations";

export const WRITE_TOOL_NAMES = [
  "create_outline",
  "rename_outline",
  "set_outline_title",
  "delete_outline",
  "append_markdown",
  "paste_outline",
  "add_node",
  "set_node_text",
  "set_node_status",
  "move_node",
  "indent_node",
  "outdent_node",
  "delete_node",
  "apply_edits",
  "restore_checkpoint",
] as const;

const MAX_IDEMPOTENCY_ENTRIES = 200;
const IDEMPOTENCY_FILE = "mcp-idempotency.json";

export interface WriterOptions {
  storage: FsOutlineStorage;
  dataDir: string;
  forceReadOnly?: boolean;
  now?: () => Date;
  /** Test seam: bypass the loopback bridge even if mcp-bridge.json exists. */
  disableBridge?: boolean;
  onChanged?: (outlineId: string) => void;
}

interface IdempotencyEntry {
  timestamp: number;
  result: Record<string, unknown>;
}

interface IdempotencyFile {
  version: 1;
  entries: Record<string, IdempotencyEntry>;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new WriteError("storage_error", "Unexpected response shape");
  }
  return value as Record<string, unknown>;
}

function requireString(value: unknown, field: string, maxLength = 200_000): string {
  if (typeof value !== "string") throw new WriteError("invalid_argument", `${field} must be a string`);
  if (value.length > maxLength) throw new WriteError("invalid_argument", `${field} is too long`);
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requireString(value, field);
}

function optionalNodeId(value: unknown, field: string): string | null | undefined {
  if (value === undefined || value === null) return value === null ? null : undefined;
  if (typeof value !== "string" || value.length === 0 || value.length > 128) {
    throw new WriteError("invalid_argument", `${field} must be a node id`);
  }
  return value;
}

function requireOutlineId(args: Record<string, unknown>): string {
  const id = requireString(args.outlineId, "outlineId", 64);
  if (!isValidOutlineId(id)) throw new WriteError("invalid_outline_id", "Invalid outline id");
  return id;
}

function requireNodeId(args: Record<string, unknown>, field: string): string {
  const id = requireString(args[field], field, 128);
  if (id.length === 0) throw new WriteError("invalid_argument", `${field} is required`);
  return id;
}

export class OutlineWriter {
  readonly #storage: FsOutlineStorage;
  readonly #dataDir: string;
  readonly #forceReadOnly: boolean;
  readonly #now: () => Date;
  readonly #disableBridge: boolean;
  readonly #onChanged: ((outlineId: string) => void) | undefined;
  readonly #checkpointed = new Set<string>();

  constructor(options: WriterOptions) {
    this.#storage = options.storage;
    this.#dataDir = path.resolve(options.dataDir);
    this.#forceReadOnly = options.forceReadOnly === true;
    this.#now = options.now ?? (() => new Date());
    this.#disableBridge = options.disableBridge === true;
    this.#onChanged = options.onChanged;
  }

  async writesEnabled(): Promise<boolean> {
    if (this.#forceReadOnly) return false;
    return this.#storage.readAllowWrites();
  }

  async #assertWritesEnabled(): Promise<void> {
    if (this.#forceReadOnly) {
      throw new WriteError("writes_disabled", "MCP writes are disabled because --read-only was passed");
    }
    if (!(await this.#storage.readAllowWrites())) {
      throw new WriteError(
        "writes_disabled",
        "MCP writes are disabled. Enable 'Allow MCP writes' in au-outline Settings and restart no services; changes apply immediately.",
      );
    }
  }

  async #index(): Promise<OutlineIndexFile> {
    const idx = await readIndex(this.#storage);
    return {
      version: 1,
      outlines: idx.outlines,
      lastOpenedId: idx.lastOpenedId,
      ...(idx.hiddenRemoteIds ? { hiddenRemoteIds: idx.hiddenRemoteIds } : {}),
    };
  }

  async #persistIndex(idx: OutlineIndexFile): Promise<void> {
    await this.#storage.writeIndex(JSON.stringify(idx));
  }

  async #withLockedStore<T>(
    outlineId: string,
    expectedVersion: Frontier | undefined,
    fn: (store: OutlineStore, lock: AcquiredLock) => Promise<T>,
    options: { requireIndexEntry?: boolean } = {},
  ): Promise<T> {
    const index = await this.#index();
    const entry = index.outlines.find((o) => o.id === outlineId);
    if (options.requireIndexEntry !== false && !entry) {
      throw new WriteError("outline_not_found", `Outline not found: ${outlineId}`);
    }
    if (!(await this.#storage.outlineExists(outlineId))) {
      throw new WriteError("outline_not_found", `Outline not found: ${outlineId}`);
    }
    const lock = await acquireOutlineLock(this.#storage, outlineId, "sidecar", {
      now: () => this.#now().getTime(),
    });
    let store: OutlineStore | null = null;
    try {
      store = await openStore(outlineId, this.#storage);
      checkExpectedVersion(store, expectedVersion);
      return await fn(store, lock);
    } finally {
      store?.close();
      await lock.release();
    }
  }

  #captureFrontiers(store: OutlineStore) {
    return frontiersOfStore(store);
  }

  async #maybeCheckpoint(outlineId: string, preFrontiers: ReturnType<typeof frontiersOfStore>): Promise<void> {
    if (this.#checkpointed.has(outlineId)) return;
    this.#checkpointed.add(outlineId);
    try {
      await recordHistoryFrontiers(this.#storage, outlineId, preFrontiers, "Before MCP write", this.#now().getTime());
    } catch {
      // History is assistive; do not fail a valid mutation because a checkpoint could not be saved.
    }
  }

  async #persistStore(outlineId: string, store: OutlineStore): Promise<void> {
    await this.#storage.compact(outlineId, store.save());
    const idx = await this.#index();
    const next: OutlineIndexFile = {
      ...idx,
      outlines: idx.outlines.map((o) =>
        o.id === outlineId ? { ...o, title: store.title() || o.title, updatedAt: this.#now().getTime() } : o,
      ),
    };
    await this.#persistIndex(next);
  }

  async #runStandaloneSingle(
    tool: string,
    outlineId: string,
    edits: OutlineEdit[],
    expectedVersion: Frontier | undefined,
  ): Promise<Record<string, unknown>> {
    return this.#withLockedStore(outlineId, expectedVersion, async (store) => {
      const preFrontiers = this.#captureFrontiers(store);
      const result = applyEdits(store, edits);
      await this.#maybeCheckpoint(outlineId, preFrontiers);
      await this.#persistStore(outlineId, store);
      return {
        outlineId,
        tool,
        version: frontierOf(store),
        changedNodeIds: result.changedNodeIds,
        createdNodeIds: result.createdNodeIds,
      };
    });
  }

  async #standaloneCreate(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const title = requireString(args.title ?? "", "title", 1000);
    const markdown = optionalString(args.markdown, "markdown") ?? "";
    const id = newId();
    const store = OutlineStore.create(title);
    try {
      let changedNodeIds: string[] = [];
      let createdNodeIds: string[] = [];
      if (markdown.trim() !== "") {
        const result = applyEdit(store, { op: "append_markdown", markdown });
        changedNodeIds = result.changedNodeIds;
        createdNodeIds = result.createdNodeIds;
      }
      await this.#storage.compact(id, store.save());
      const index = await this.#index();
      const next: OutlineIndexFile = {
        ...index,
        outlines: [...index.outlines, { id, title, updatedAt: this.#now().getTime() }],
        lastOpenedId: id,
      };
      await this.#persistIndex(next);
      return {
        outlineId: id,
        tool: "create_outline",
        title,
        created: true,
        version: frontierOf(store),
        changedNodeIds,
        createdNodeIds,
      };
    } finally {
      store.close();
    }
  }

  async #standaloneDelete(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const outlineId = requireOutlineId(args);
    const expectedVersion = parseExpectedVersion(args.expectedVersion);
    const index = await this.#index();
    const entry = index.outlines.find((o) => o.id === outlineId);
    if (!entry) throw new WriteError("outline_not_found", `Outline not found: ${outlineId}`);
    if (!(await this.#storage.outlineExists(outlineId))) {
      throw new WriteError("outline_not_found", `Outline not found: ${outlineId}`);
    }
    const lock = await acquireOutlineLock(this.#storage, outlineId, "sidecar", {
      now: () => this.#now().getTime(),
    });
    let store: OutlineStore | null = null;
    try {
      store = await openStore(outlineId, this.#storage);
      checkExpectedVersion(store, expectedVersion);
      const preFrontiers = this.#captureFrontiers(store);
      await this.#maybeCheckpoint(outlineId, preFrontiers);
      const version = frontierOf(store);
      const trashedTo = await this.#storage.trashOutline(outlineId);
      const hidden = index.hiddenRemoteIds ?? [];
      const next: OutlineIndexFile = {
        ...index,
        outlines: index.outlines.filter((o) => o.id !== outlineId),
        lastOpenedId: index.lastOpenedId === outlineId ? null : index.lastOpenedId,
        hiddenRemoteIds: hidden.includes(outlineId) ? hidden : [...hidden, outlineId],
      };
      await this.#persistIndex(next);
      return {
        outlineId,
        tool: "delete_outline",
        deleted: true,
        trashedTo,
        version,
        changedNodeIds: [],
        warnings: ["R2 objects are untouched; recover the outline from the local trash directory if needed"],
      };
    } finally {
      store?.close();
      await lock.release();
    }
  }

  async #standaloneApply(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const outlineId = requireOutlineId(args);
    const edits = validateBatch(args.edits);
    const dryRun = args.dryRun === true;
    const expectedVersion = parseExpectedVersion(args.expectedVersion);
    if (dryRun) {
      const index = await this.#index();
      if (!index.outlines.some((o) => o.id === outlineId)) {
        throw new WriteError("outline_not_found", `Outline not found: ${outlineId}`);
      }
      const store = await openStore(outlineId, this.#storage);
      try {
        checkExpectedVersion(store, expectedVersion);
        const preview = previewEdits(store, edits);
        return { outlineId, ...preview, version: frontierOf(store), changedNodeIds: preview.changedNodeIds };
      } finally {
        store.close();
      }
    }
    return this.#withLockedStore(outlineId, expectedVersion, async (store) => {
      const preFrontiers = this.#captureFrontiers(store);
      const result = applyEdits(store, edits);
      await this.#maybeCheckpoint(outlineId, preFrontiers);
      await this.#persistStore(outlineId, store);
      return {
        outlineId,
        tool: "apply_edits",
        version: frontierOf(store),
        changedNodeIds: result.changedNodeIds,
        createdNodeIds: result.createdNodeIds,
      };
    });
  }

  async #standaloneRestore(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const outlineId = requireOutlineId(args);
    const checkpointId = requireString(args.checkpointId, "checkpointId", 128);
    const expectedVersion = parseExpectedVersion(args.expectedVersion);
    const history = parseHistory(await this.#storage.readHistory(outlineId));
    const checkpoint = history.checkpoints.find((c) => c.id === checkpointId);
    if (!checkpoint) throw new WriteError("checkpoint_not_found", `Checkpoint not found: ${checkpointId}`);
    return this.#withLockedStore(outlineId, expectedVersion, async (store) => {
      const before = OutlineStore.load(store.save());
      try {
        const preFrontiers = this.#captureFrontiers(store);
        const ok = store.revertToFrontiers(checkpoint.frontiers);
        if (!ok) throw new WriteError("storage_error", "Unable to restore checkpoint");
        const changedNodeIds = changedBetween(before, store);
        await this.#maybeCheckpoint(outlineId, preFrontiers);
        await this.#persistStore(outlineId, store);
        return {
          outlineId,
          tool: "restore_checkpoint",
          restoredCheckpointId: checkpointId,
          version: frontierOf(store),
          changedNodeIds,
          createdNodeIds: [],
        };
      } finally {
        before.close();
      }
    });
  }

  async #standaloneRename(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const outlineId = requireOutlineId(args);
    const title = requireString(args.title, "title", 1000);
    const expectedVersion = parseExpectedVersion(args.expectedVersion);
    return this.#runStandaloneSingle(
      "rename_outline",
      outlineId,
      [{ op: "rename_outline", title }],
      expectedVersion,
    );
  }

  async #standaloneNodeEdit(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const outlineId = requireOutlineId(args);
    const expectedVersion = parseExpectedVersion(args.expectedVersion);
    let edit: OutlineEdit;
    switch (tool) {
      case "add_node":
        edit = {
          op: "add_node",
          parentId: optionalNodeId(args.parentId, "parentId") ?? null,
          afterId: optionalNodeId(args.afterId, "afterId") ?? null,
          text: requireString(args.text, "text"),
        };
        break;
      case "set_node_text":
        edit = { op: "set_node_text", nodeId: requireNodeId(args, "nodeId"), text: requireString(args.text, "text") };
        break;
      case "set_node_status": {
        const status = args.status;
        if (status !== null && status !== "todo" && status !== "doing" && status !== "done") {
          throw new WriteError("invalid_argument", "status must be todo, doing, done or null");
        }
        edit = { op: "set_node_status", nodeId: requireNodeId(args, "nodeId"), status };
        break;
      }
      case "move_node": {
        const position = args.position;
        if (position !== "before" && position !== "after" && position !== "inside") {
          throw new WriteError("invalid_argument", "position must be before, after or inside");
        }
        edit = {
          op: "move_node",
          nodeId: requireNodeId(args, "nodeId"),
          targetId: requireNodeId(args, "targetId"),
          position,
        };
        break;
      }
      case "indent_node":
      case "outdent_node":
      case "delete_node":
        edit = { op: tool, nodeId: requireNodeId(args, "nodeId") };
        break;
      case "append_markdown":
        edit = {
          op: "append_markdown",
          markdown: requireString(args.markdown, "markdown", 5 * 1024 * 1024),
          parentId: optionalNodeId(args.parentId, "parentId") ?? null,
          afterId: optionalNodeId(args.afterId, "afterId") ?? null,
        };
        break;
      case "paste_outline":
        edit = {
          op: "append_markdown",
          markdown: requireString(args.text ?? args.markdown, "text", 5 * 1024 * 1024),
          parentId: optionalNodeId(args.parentId, "parentId") ?? null,
          afterId: optionalNodeId(args.afterId, "afterId") ?? null,
        };
        break;
      default:
        throw new WriteError("invalid_argument", `Unknown write tool: ${tool}`);
    }
    return this.#runStandaloneSingle(tool, outlineId, [edit], expectedVersion);
  }

  async #idempotencyRead(): Promise<IdempotencyFile> {
    const file = path.join(this.#dataDir, IDEMPOTENCY_FILE);
    try {
      const info = await lstat(file);
      if (info.isSymbolicLink() || !info.isFile() || info.size > 2 * 1024 * 1024) {
        return { version: 1, entries: {} };
      }
      const parsed = JSON.parse(await readFile(file, "utf8")) as Partial<IdempotencyFile>;
      if (parsed.version !== 1 || typeof parsed.entries !== "object" || parsed.entries === null) {
        return { version: 1, entries: {} };
      }
      return { version: 1, entries: parsed.entries };
    } catch {
      return { version: 1, entries: {} };
    }
  }

  async #idempotencyWrite(file: IdempotencyFile): Promise<void> {
    await mkdir(this.#dataDir, { recursive: true, mode: 0o700 });
    const target = path.join(this.#dataDir, IDEMPOTENCY_FILE);
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
    const handle = await open(tmp, "w", 0o600);
    try {
      await handle.writeFile(JSON.stringify(file));
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await rename(tmp, target);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
  }

  async #idempotencyGet(outlineId: string, key: string): Promise<Record<string, unknown> | null> {
    const file = await this.#idempotencyRead();
    const entry = file.entries[`${outlineId}:${key}`];
    return entry ? entry.result : null;
  }

  async #idempotencyPut(outlineId: string, key: string, result: Record<string, unknown>): Promise<void> {
    const file = await this.#idempotencyRead();
    const full = `${outlineId}:${key}`;
    file.entries[full] = { timestamp: this.#now().getTime(), result };
    const keys = Object.keys(file.entries);
    if (keys.length > MAX_IDEMPOTENCY_ENTRIES) {
      keys
        .sort((a, b) => file.entries[a]!.timestamp - file.entries[b]!.timestamp)
        .slice(0, keys.length - MAX_IDEMPOTENCY_ENTRIES)
        .forEach((old) => delete file.entries[old]);
    }
    await this.#idempotencyWrite(file);
  }

  async #routeBridge(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    if (this.#disableBridge) return null;
    const bridge = await readBridgeFile(this.#dataDir);
    if (!bridge) {
      if (tool === "create_outline" || tool === "delete_outline") return null;
      const outlineId = typeof args.outlineId === "string" ? args.outlineId : null;
      if (outlineId && isValidOutlineId(outlineId)) {
        const lock = parseOutlineLock(await this.#storage.readLock(outlineId));
        if (lock && !isLockStale(lock, this.#now().getTime())) {
          throw new WriteError("outline_in_use", `Outline is in use by ${lock.owner} (pid ${lock.pid}); app bridge is unavailable`, {
            owner: lock.owner,
            pid: lock.pid,
          });
        }
      }
      return null;
    }
    if (tool === "create_outline" || tool === "delete_outline") {
      try {
        return asRecord(await callBridge(this.#dataDir, tool, args));
      } catch (error) {
        if (error instanceof WriteError) throw error;
        throw new WriteError("bridge_unavailable", "The running app bridge did not answer");
      }
    }
    const outlineId = typeof args.outlineId === "string" ? args.outlineId : null;
    if (!outlineId || !isValidOutlineId(outlineId)) return null;
    const lock = parseOutlineLock(await this.#storage.readLock(outlineId));
    if (!lock || lock.owner !== "app" || isLockStale(lock, this.#now().getTime())) return null;
    try {
      return asRecord(await callBridge(this.#dataDir, tool, args));
    } catch (error) {
      if (error instanceof WriteError && error.code === "outline_not_open") {
        throw new WriteError("outline_in_use", "Outline is held by the app but not open in the bridge", { owner: "app" });
      }
      if (error instanceof WriteError && (error.code === "outline_in_use" || error.code === "bridge_unavailable")) {
        throw new WriteError("outline_in_use", error.message, { owner: "app" });
      }
      throw error;
    }
  }

  async listHistory(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const outlineId = requireOutlineId(args);
    const index = await this.#index();
    if (!index.outlines.some((o) => o.id === outlineId)) {
      throw new WriteError("outline_not_found", `Outline not found: ${outlineId}`);
    }
    const history = parseHistory(await this.#storage.readHistory(outlineId));
    return {
      outlineId,
      checkpoints: history.checkpoints.map((c) => ({
        id: c.id,
        timestamp: c.timestamp,
        label: c.label,
        frontiers: c.frontiers,
      })),
    };
  }

  async execute(
    tool: string,
    rawArgs: Record<string, unknown>,
    client?: AuditClient | null,
  ): Promise<Record<string, unknown>> {
    if (tool === "list_history") return this.listHistory(rawArgs);
    if (!(WRITE_TOOL_NAMES as readonly string[]).includes(tool)) {
      throw new WriteError("invalid_argument", `Unknown write tool: ${tool}`);
    }
    const started = performance.now();
    let outlineId: string | null = typeof rawArgs.outlineId === "string" ? rawArgs.outlineId : null;
    const dryRun = tool === "apply_edits" && rawArgs.dryRun === true;
    try {
      await this.#assertWritesEnabled();
      const idempotencyKey =
        tool === "apply_edits" ? optionalString(rawArgs.idempotencyKey, "idempotencyKey") : undefined;
      let result: Record<string, unknown>;
      if (tool === "apply_edits" && idempotencyKey !== undefined) {
        if (idempotencyKey.length === 0 || idempotencyKey.length > 200) {
          throw new WriteError("invalid_argument", "idempotencyKey must be 1-200 characters");
        }
        const outlineIdValue = requireOutlineId(rawArgs);
        const cached = await this.#idempotencyGet(outlineIdValue, idempotencyKey);
        if (cached) return { ...cached, idempotent: true };
      }
      const bridged = await this.#routeBridge(tool, rawArgs);
      if (bridged) {
        result = bridged;
      } else {
        switch (tool) {
          case "create_outline":
            result = await this.#standaloneCreate(rawArgs);
            break;
          case "delete_outline":
            result = await this.#standaloneDelete(rawArgs);
            break;
          case "rename_outline":
          case "set_outline_title":
            result = await this.#standaloneRename({ ...rawArgs, expectedVersion: rawArgs.expectedVersion });
            break;
          case "apply_edits":
            result = await this.#standaloneApply(rawArgs);
            break;
          case "restore_checkpoint":
            result = await this.#standaloneRestore(rawArgs);
            break;
          default:
            result = await this.#standaloneNodeEdit(tool, rawArgs);
            break;
        }
      }
      if (typeof result.outlineId === "string") outlineId = result.outlineId;
      if (tool === "apply_edits" && !dryRun && typeof rawArgs.idempotencyKey === "string") {
        const outlineIdValue = requireOutlineId(rawArgs);
        await this.#idempotencyPut(outlineIdValue, rawArgs.idempotencyKey, result);
      }
      if (outlineId && !dryRun) this.#onChanged?.(outlineId);
      if (!dryRun) {
        await appendAudit(this.#dataDir, {
          timestamp: this.#now().toISOString(),
          client: client ?? null,
          tool,
          outlineId,
          nodeIds: Array.isArray(result.changedNodeIds)
            ? result.changedNodeIds.filter((x): x is string => typeof x === "string")
            : [],
          frontier: isFrontier(result.version) ? result.version : null,
          durationMs: Math.round((performance.now() - started) * 10) / 10,
          outcome: "ok",
        });
      }
      return result;
    } catch (error) {
      if (
        !dryRun &&
        error instanceof WriteError &&
        ["outline_in_use", "bridge_unavailable", "version_mismatch", "storage_error"].includes(error.code)
      ) {
        await appendAudit(this.#dataDir, {
          timestamp: this.#now().toISOString(),
          client: client ?? null,
          tool,
          outlineId,
          nodeIds: [],
          frontier: null,
          durationMs: Math.round((performance.now() - started) * 10) / 10,
          outcome: `error:${error.code}`,
        });
      }
      throw error;
    }
  }
}

function isFrontier(value: unknown): value is Frontier {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return Object.values(value as Record<string, unknown>).every((v) => typeof v === "number");
}
