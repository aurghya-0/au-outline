import { buildClipboardNodes, toMarkdown, toOpml } from "../model/clipboard";
import { flattenRows } from "../model/flatten";
import { referencesNode } from "../model/refs";
import { parseTags } from "../model/tags";
import type { HorizonStatus, ProgressStatus } from "../model/status";
import type { NodeId } from "../model/types";
import { readIndex } from "../persistence";
import type { OutlineIndexEntry, OutlineStorage } from "../persistence";
import { openStore } from "../persistence";
import { GlobalSearchIndex } from "../search/globalSearch";
import type { GlobalSearchHit } from "../search/globalSearch";
import type { OutlineStore } from "../store/outlineStore";
import { ToolError } from "./errors";
import { frontierOf } from "./operations";
import { isValidOutlineId } from "./ids";

export const DEFAULT_PAGE_LIMIT = 200;
export const MAX_PAGE_LIMIT = 1000;
export const DEFAULT_MAX_BYTES = 256 * 1024;
export const MIN_MAX_BYTES = 16 * 1024;
export const MAX_MAX_BYTES = 1024 * 1024;
export const MAX_EXPORT_BYTES = 5 * 1024 * 1024;
export const MAX_OUTLINE_NODES = 100_000;
export const MAX_ROW_TEXT_CHARS = 16_000;
export const MAX_SUMMARY_TEXT_CHARS = 200;

const MAX_CACHED_OUTLINES = 3;

export interface McpReadStorage extends OutlineStorage {
  /** Cheap signature used to invalidate cached stores when storage changes. */
  signature(id: string): Promise<string>;
  /** Whether the outline has local sync state (used for the localOnly marker). */
  hasSyncState(id: string): Promise<boolean>;
}

export interface OutlineServiceOptions {
  maxNodes?: number;
  maxCachedOutlines?: number;
  now?: () => Date;
  locale?: string;
}

export interface OutlineSummary {
  id: string;
  title: string;
  updatedAt: number;
  nodeCount: number | null;
  localOnly: boolean;
}

export interface OutlineRow {
  id: NodeId;
  parentId: NodeId | null;
  depth: number;
  rank: string;
  text: string;
  progress: ProgressStatus | null;
  horizon: HorizonStatus | null;
  textTruncated?: true;
}

interface ViewRow {
  id: NodeId;
  parentId: NodeId | null;
  depth: number;
  rank: string;
  hasChildren: boolean;
  progress: ProgressStatus | null;
  horizon: HorizonStatus | null;
}

interface OutlineView {
  rows: ViewRow[];
  byId: Map<NodeId, ViewRow>;
}

interface CachedOutline {
  signature: string;
  store: OutlineStore;
  view: OutlineView | null;
  texts: Map<NodeId, string> | null;
}

interface OutlineCursor {
  v: 1;
  i: string;
  o: number;
  r: string | null;
  m: number | null;
}

interface SearchCursor {
  v: 1;
  o: number;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function encodeCursor(cursor: OutlineCursor | SearchCursor): string {
  return bytesToBase64Url(utf8Encoder.encode(JSON.stringify(cursor)));
}

function decodeBase64Json(cursor: string): unknown {
  if (!/^[A-Za-z0-9_-]+$/.test(cursor) || cursor.length > 4096) {
    throw new ToolError("invalid_cursor", "Cursor is not a valid pagination cursor");
  }
  try {
    return JSON.parse(utf8Decoder.decode(base64UrlToBytes(cursor)));
  } catch {
    throw new ToolError("invalid_cursor", "Cursor is not a valid pagination cursor");
  }
}

function decodeOutlineCursor(cursor: string, outlineId: string, rootId: string | null, maxDepth: number | null): number {
  const raw = decodeBase64Json(cursor) as Partial<OutlineCursor> | null;
  if (
    !raw ||
    typeof raw !== "object" ||
    raw.v !== 1 ||
    raw.i !== outlineId ||
    raw.r !== rootId ||
    raw.m !== maxDepth ||
    typeof raw.o !== "number" ||
    !Number.isInteger(raw.o) ||
    raw.o < 0
  ) {
    throw new ToolError("invalid_cursor", "Cursor does not belong to this outline page request");
  }
  return raw.o;
}

function decodeSearchCursor(cursor: string): number {
  const raw = decodeBase64Json(cursor) as Partial<SearchCursor> | null;
  if (!raw || typeof raw !== "object" || raw.v !== 1 || typeof raw.o !== "number" || !Number.isInteger(raw.o) || raw.o < 0) {
    throw new ToolError("invalid_cursor", "Invalid search cursor");
  }
  return raw.o;
}

function validateLimit(value: number | undefined, fallback: number, max: number): number {
  const limit = value ?? fallback;
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw new ToolError("invalid_argument", `limit must be an integer between 1 and ${max}`);
  }
  return limit;
}

function validateMaxBytes(value: number | undefined): number {
  const maxBytes = value ?? DEFAULT_MAX_BYTES;
  if (!Number.isInteger(maxBytes) || maxBytes < MIN_MAX_BYTES || maxBytes > MAX_MAX_BYTES) {
    throw new ToolError("invalid_argument", `maxBytes must be an integer between ${MIN_MAX_BYTES} and ${MAX_MAX_BYTES}`);
  }
  return maxBytes;
}

function clipText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}…`;
}

function clipRowText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: `${text.slice(0, maxChars)}…`, truncated: true };
}

function byteLength(value: unknown): number {
  return utf8Encoder.encode(JSON.stringify(value)).length;
}

function byteLengthUtf8(value: string): number {
  return utf8Encoder.encode(value).length;
}

/** Read-only view over local outlines shared by MCP tools and resources. */
export class OutlineService {
  readonly #storage: McpReadStorage;
  readonly #maxNodes: number;
  readonly #maxCachedOutlines: number;
  readonly #now: () => Date;
  readonly #locale: string | undefined;
  readonly #cache = new Map<string, CachedOutline>();
  readonly #searchSignatures = new Map<string, string>();
  readonly #search: GlobalSearchIndex;
  #entriesCache: OutlineIndexEntry[] = [];

  constructor(storage: McpReadStorage, options: OutlineServiceOptions = {}) {
    this.#storage = storage;
    this.#maxNodes = options.maxNodes ?? MAX_OUTLINE_NODES;
    this.#maxCachedOutlines = options.maxCachedOutlines ?? MAX_CACHED_OUTLINES;
    this.#now = options.now ?? (() => new Date());
    this.#locale = options.locale;
    this.#search = new GlobalSearchIndex(storage as unknown as OutlineStorage, () => this.#entriesCache);
  }

  close(): void {
    for (const cached of this.#cache.values()) cached.store.close();
    this.#cache.clear();
    this.#search.clear();
  }

  /** Drop cached store/search state after a write (bridge or standalone). */
  invalidate(outlineId: string): void {
    const cached = this.#cache.get(outlineId);
    if (cached) {
      cached.store.close();
      this.#cache.delete(outlineId);
    }
    this.#search.invalidate(outlineId);
    this.#searchSignatures.delete(outlineId);
  }

  async #entries(): Promise<OutlineIndexEntry[]> {
    const index = await readIndex(this.#storage);
    const seen = new Set<string>();
    const entries: OutlineIndexEntry[] = [];
    for (const entry of index.outlines) {
      if (!isValidOutlineId(entry.id) || seen.has(entry.id)) continue;
      seen.add(entry.id);
      entries.push(entry);
    }
    return entries;
  }

  async #requireEntry(outlineId: string): Promise<OutlineIndexEntry> {
    if (!isValidOutlineId(outlineId)) {
      throw new ToolError("invalid_outline_id", "Outline id must be 1-64 ASCII letters, digits, '-' or '_'");
    }
    const entry = (await this.#entries()).find((e) => e.id === outlineId);
    if (!entry) throw new ToolError("outline_not_found", `Outline not found: ${outlineId}`);
    return entry;
  }

  #touch(id: string, cached: CachedOutline): void {
    this.#cache.delete(id);
    this.#cache.set(id, cached);
    while (this.#cache.size > this.#maxCachedOutlines) {
      const oldest = this.#cache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      const evicted = this.#cache.get(oldest);
      evicted?.store.close();
      this.#cache.delete(oldest);
    }
  }

  async #load(outlineId: string, allowLarge = false): Promise<{ entry: OutlineIndexEntry; cached: CachedOutline }> {
    const entry = await this.#requireEntry(outlineId);
    const signature = await this.#storage.signature(outlineId);
    if (signature === "missing") throw new ToolError("outline_not_found", `Outline not found: ${outlineId}`);
    if (signature === "unsafe") throw new ToolError("storage_error", "Outline files are unavailable or unsafe");
    const existing = this.#cache.get(outlineId);
    if (existing && existing.signature === signature) {
      this.#touch(outlineId, existing);
      this.#assertSize(existing, allowLarge);
      return { entry, cached: existing };
    }
    if (existing) {
      existing.store.close();
      this.#cache.delete(outlineId);
    }
    let store: OutlineStore;
    try {
      store = await openStore(outlineId, this.#storage);
    } catch (error) {
      if (error instanceof ToolError) throw error;
      throw new ToolError("storage_error", "Unable to open local outline");
    }
    const cached: CachedOutline = { signature, store, view: null, texts: null };
    this.#touch(outlineId, cached);
    try {
      this.#assertSize(cached, allowLarge);
    } catch (error) {
      this.#cache.delete(outlineId);
      store.close();
      throw error;
    }
    return { entry, cached };
  }

  #assertSize(cached: CachedOutline, allowLarge: boolean): void {
    if (allowLarge) return;
    if (cached.store.state.liveCount > this.#maxNodes) {
      throw new ToolError(
        "outline_too_large",
        `Outline has ${cached.store.state.liveCount} nodes (limit ${this.#maxNodes})`,
      );
    }
  }

  #view(cached: CachedOutline): OutlineView {
    if (cached.view) return cached.view;
    const rows = flattenRows(cached.store.state, { ignoreCollapsed: true });
    const outRows: ViewRow[] = [];
    const byId = new Map<NodeId, ViewRow>();
    for (const row of rows) {
      const node = cached.store.state.nodes.get(row.id);
      const viewRow: ViewRow = {
        id: row.id,
        parentId: node ? node.parentId : null,
        depth: row.depth,
        rank: node ? node.rank : "",
        hasChildren: row.hasChildren,
        progress: cached.store.state.progress.get(row.id) ?? null,
        horizon: cached.store.state.horizon.get(row.id) ?? null,
      };
      outRows.push(viewRow);
      byId.set(row.id, viewRow);
    }
    cached.view = { rows: outRows, byId };
    return cached.view;
  }

  #texts(cached: CachedOutline): Map<NodeId, string> {
    if (cached.texts) return cached.texts;
    const texts = new Map<NodeId, string>();
    const handles = cached.store.textHandles();
    for (const [id, handle] of handles) texts.set(id, handle.toString());
    cached.texts = texts;
    return texts;
  }

  #text(cached: CachedOutline, id: NodeId): string {
    if (cached.texts) return cached.texts.get(id) ?? "";
    return cached.store.getText(id);
  }

  // ---- tools ---------------------------------------------------------------

  async listOutlines(): Promise<{ outlines: OutlineSummary[] }> {
    const entries = await this.#entries();
    const outlines: OutlineSummary[] = [];
    for (const entry of entries) {
      let title = entry.title;
      let nodeCount: number | null = null;
      try {
        const { cached } = await this.#load(entry.id, true);
        nodeCount = cached.store.state.liveCount;
        title = cached.store.title() || entry.title;
      } catch {
        nodeCount = null;
      }
      const localOnly = !(await this.#storage.hasSyncState(entry.id));
      outlines.push({
        id: entry.id,
        title,
        updatedAt: entry.updatedAt,
        nodeCount,
        localOnly,
      });
    }
    return { outlines };
  }

  async getOutline(args: {
    outlineId: string;
    rootId?: string;
    limit?: number;
    maxDepth?: number;
    maxBytes?: number;
    cursor?: string;
  }): Promise<Record<string, unknown>> {
    const outlineId = args.outlineId;
    const rootId = args.rootId ?? null;
    const limit = validateLimit(args.limit, DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT);
    const maxBytes = validateMaxBytes(args.maxBytes);
    const maxDepth = args.maxDepth ?? null;
    if (maxDepth !== null && (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 200)) {
      throw new ToolError("invalid_argument", "maxDepth must be an integer between 0 and 200");
    }
    const { entry, cached } = await this.#load(outlineId);
    const view = this.#view(cached);
    if (rootId !== null && !view.byId.has(rootId)) {
      throw new ToolError("node_not_found", `Node not found: ${rootId}`);
    }
    const offset = args.cursor ? decodeOutlineCursor(args.cursor, outlineId, rootId, maxDepth) : 0;

    const candidates: ViewRow[] = [];
    if (rootId === null) {
      for (const row of view.rows) {
        if (maxDepth !== null && row.depth > maxDepth) continue;
        candidates.push(row);
      }
    } else {
      const rootRow = view.byId.get(rootId)!;
      const stack: NodeId[] = [rootId];
      const seen = new Set<NodeId>();
      const subtree: Array<{ row: ViewRow; relDepth: number }> = [];
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        const row = view.byId.get(id);
        if (!row) continue;
        const relDepth = Math.max(0, row.depth - rootRow.depth);
        if (maxDepth !== null && relDepth > maxDepth) continue;
        subtree.push({ row, relDepth });
        const children = cached.store.state.liveChildren(id);
        for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
      }
      for (const item of subtree) candidates.push(item.row);
    }
    if (offset > candidates.length) {
      throw new ToolError("invalid_cursor", "Cursor is past the end of this outline");
    }

    const rows: OutlineRow[] = [];
    const warnings: string[] = [];
    let textTruncated = false;
    let hitByteCap = false;
    let index = offset;
    let usedBytes = 0;
    const envelopeBytes = 2048;
    const rowBudget = Math.max(1024, maxBytes - envelopeBytes);
    for (; index < candidates.length && rows.length < limit; index++) {
      const candidate = candidates[index]!;
      const fullText = this.#text(cached, candidate.id);
      let maxChars = MAX_ROW_TEXT_CHARS;
      let row: OutlineRow = {
        id: candidate.id,
        parentId: candidate.parentId,
        depth: candidate.depth,
        rank: candidate.rank,
        text: fullText,
        progress: candidate.progress,
        horizon: candidate.horizon,
      };
      let clipped = clipRowText(fullText, maxChars);
      if (clipped.truncated) textTruncated = true;
      row = { ...row, text: clipped.text };
      if (clipped.truncated) row.textTruncated = true;
      let rowBytes = byteLength(row) + 1;
      if (rows.length === 0 && rowBytes > rowBudget) {
        maxChars = Math.max(0, Math.floor((clipped.text.length * rowBudget) / rowBytes));
        clipped = clipRowText(fullText, maxChars);
        row = {
          id: candidate.id,
          parentId: candidate.parentId,
          depth: candidate.depth,
          rank: candidate.rank,
          text: clipped.text,
          progress: candidate.progress,
          horizon: candidate.horizon,
          ...(clipped.truncated ? { textTruncated: true as const } : {}),
        };
        rowBytes = byteLength(row) + 1;
      }
      if (rows.length > 0 && usedBytes + rowBytes > rowBudget) {
        hitByteCap = true;
        break;
      }
      rows.push(row);
      usedBytes += rowBytes;
      if (row.textTruncated) textTruncated = true;
    }
    if (index < candidates.length) {
      if (hitByteCap && !warnings.some((w) => w.includes("byte"))) {
        warnings.push(`response byte cap (${maxBytes}) reached; continue with nextCursor`);
      }
    }
    if (textTruncated) warnings.push(`row text truncated to ${MAX_ROW_TEXT_CHARS} characters or fewer`);
    const hasMore = index < candidates.length;
    const nextCursor = hasMore ? encodeCursor({ v: 1, i: outlineId, o: index, r: rootId, m: maxDepth }) : null;
    const response: Record<string, unknown> = {
      outline: {
        id: entry.id,
        title: cached.store.title() || entry.title,
        updatedAt: entry.updatedAt,
        nodeCount: cached.store.state.liveCount,
        localOnly: !(await this.#storage.hasSyncState(outlineId)),
      },
      version: frontierOf(cached.store),
      rows,
      nextCursor,
      hasMore,
      totalRows: candidates.length,
    };
    if (warnings.length > 0) response.warnings = warnings;
    return response;
  }

  async getNode(args: { outlineId: string; nodeId: string }): Promise<Record<string, unknown>> {
    const outlineId = args.outlineId;
    const nodeId = args.nodeId;
    const { entry, cached } = await this.#load(outlineId);
    const view = this.#view(cached);
    const row = view.byId.get(nodeId);
    if (!row) throw new ToolError("node_not_found", `Node not found: ${nodeId}`);
    const warnings: string[] = [];
    const fullText = this.#text(cached, nodeId);
    const clipped = clipRowText(fullText, MAX_ROW_TEXT_CHARS);
    if (clipped.truncated) warnings.push("node text truncated");

    const ancestors: Array<{ id: NodeId; text: string }> = [];
    let cur = row.parentId;
    const seen = new Set<NodeId>([nodeId]);
    while (cur !== null && !seen.has(cur) && ancestors.length < 1000) {
      seen.add(cur);
      const parent = view.byId.get(cur);
      if (!parent) break;
      ancestors.push({ id: parent.id, text: clipText(this.#text(cached, parent.id), MAX_SUMMARY_TEXT_CHARS) });
      cur = parent.parentId;
    }
    ancestors.reverse();

    const childIds = cached.store.state.liveChildren(nodeId);
    const children = childIds.slice(0, 1000).map((id) => {
      const childRow = view.byId.get(id);
      return {
        id,
        rank: childRow?.rank ?? "",
        text: clipText(this.#text(cached, id), MAX_SUMMARY_TEXT_CHARS),
        progress: childRow?.progress ?? null,
        horizon: childRow?.horizon ?? null,
      };
    });
    if (childIds.length > children.length) warnings.push(`children list limited to ${children.length}`);

    const backlinks: Array<{ id: NodeId; text: string }> = [];
    if (clipped.truncated || view.rows.length > 0) {
      const texts = this.#texts(cached);
      for (const candidate of view.rows) {
        if (candidate.id === nodeId) continue;
        const text = texts.get(candidate.id) ?? "";
        if (!text.includes("((") || !referencesNode(text, nodeId)) continue;
        backlinks.push({ id: candidate.id, text: clipText(text, MAX_SUMMARY_TEXT_CHARS) });
        if (backlinks.length >= 200) {
          warnings.push("backlinks list limited to 200");
          break;
        }
      }
    }

    const tags = [...new Set(parseTags(fullText).map((t) => t.tag))];
    const response: Record<string, unknown> = {
      outlineId: entry.id,
      version: frontierOf(cached.store),
      node: {
        id: nodeId,
        parentId: row.parentId,
        depth: row.depth,
        rank: row.rank,
        text: clipped.text,
        progress: row.progress,
        horizon: row.horizon,
        tags,
        ancestors,
        children,
        backlinks,
      },
      ...(warnings.length > 0 ? { warnings } : {}),
    };
    return response;
  }

  async searchOutlines(args: {
    query: string;
    limit?: number;
    cursor?: string;
    maxBytes?: number;
  }): Promise<Record<string, unknown>> {
    const limit = validateLimit(args.limit, 50, 200);
    const maxBytes = validateMaxBytes(args.maxBytes);
    const offset = args.cursor ? decodeSearchCursor(args.cursor) : 0;
    const entries = await this.#entries();
    this.#entriesCache = entries;
    for (const entry of entries) {
      const signature = await this.#storage.signature(entry.id);
      const previous = this.#searchSignatures.get(entry.id);
      if (previous !== signature) {
        this.#search.invalidate(entry.id);
        this.#searchSignatures.set(entry.id, signature);
      }
    }
    const all = await this.#search.search(args.query, {
      limit: offset + limit + 1,
      now: this.#now,
      locale: this.#locale,
    });
    const page = all.slice(offset, offset + limit);
    const hasMoreAfterPage = all.length > offset + page.length;
    const hits: Array<Record<string, unknown>> = [];
    const warnings: string[] = [];
    let usedBytes = 0;
    let index = 0;
    const hitBudget = Math.max(2048, maxBytes - 2048);
    for (; index < page.length; index++) {
      const hit: GlobalSearchHit = page[index]!;
      const clip = clipRowText(hit.text, 2000);
      if (clip.truncated) warnings.push("one or more hit texts were truncated");
      const out: Record<string, unknown> = {
        outlineId: hit.outlineId,
        outlineTitle: hit.outlineTitle,
        nodeId: hit.nodeId,
        depth: hit.depth,
        text: clip.text,
        breadcrumb: hit.breadcrumb,
        matchIndex: hit.matchIndex,
        matchLength: hit.matchLength,
      };
      if (clip.truncated) out.textTruncated = true;
      const size = byteLength(out) + 1;
      if (hits.length > 0 && usedBytes + size > hitBudget) {
        warnings.push("search response byte cap reached; continue with nextCursor");
        break;
      }
      hits.push(out);
      usedBytes += size;
    }
    const returned = hits.length;
    const hasMore = hasMoreAfterPage || index < page.length;
    const nextCursor = hasMore ? encodeCursor({ v: 1, o: offset + returned }) : null;
    const response: Record<string, unknown> = {
      query: args.query,
      hits,
      nextCursor,
      hasMore,
      ...(warnings.length > 0 ? { warnings: [...new Set(warnings)] } : {}),
    };
    return response;
  }

  async exportOutline(args: { outlineId: string; format: string }): Promise<Record<string, unknown>> {
    const format = args.format;
    if (format !== "markdown" && format !== "opml" && format !== "json") {
      throw new ToolError("unsupported_format", "format must be markdown, opml or json");
    }
    const { entry, cached } = await this.#load(args.outlineId);
    const store = cached.store;
    const title = store.title() || entry.title || "outline";
    const ids = store.topLevelIds();
    const nodes = buildClipboardNodes(store.state, ids, (id) => store.getText(id));
    let content: string;
    if (format === "markdown") {
      content = `${toMarkdown(nodes)}\n`;
    } else if (format === "opml") {
      content = toOpml(nodes, title);
    } else {
      content = JSON.stringify(
        { kind: "au-outline/export", version: 1, title, nodes },
        null,
        2,
      );
    }
    const bytes = byteLengthUtf8(content);
    if (bytes > MAX_EXPORT_BYTES) {
      throw new ToolError("outline_too_large", `Export is ${bytes} bytes (limit ${MAX_EXPORT_BYTES})`);
    }
    return { outlineId: entry.id, format, title, bytes, content };
  }

  // ---- resources -----------------------------------------------------------

  async listResourceMetadata(): Promise<Array<{ uri: string; name: string; description: string; mimeType: string }>> {
    const entries = await this.#entries();
    return entries.map((entry) => ({
      uri: `outline://${entry.id}`,
      name: entry.title || "(untitled)",
      description: `Outline ${entry.id}, updated ${new Date(entry.updatedAt || 0).toISOString()}`,
      mimeType: "text/markdown",
    }));
  }

  async readOutlineResource(outlineId: string): Promise<string> {
    const { entry, cached } = await this.#load(outlineId);
    const store = cached.store;
    const title = store.title() || entry.title || "Untitled";
    const nodes = buildClipboardNodes(store.state, store.topLevelIds(), (id) => store.getText(id));
    return this.#capResource(`# ${title}\n\n${toMarkdown(nodes)}\n`);
  }

  async readNodeResource(outlineId: string, nodeId: string): Promise<string> {
    const { cached } = await this.#load(outlineId);
    const view = this.#view(cached);
    if (!view.byId.has(nodeId)) throw new ToolError("node_not_found", `Node not found: ${nodeId}`);
    const nodes = buildClipboardNodes(cached.store.state, [nodeId], (id) => cached.store.getText(id));
    return this.#capResource(`${toMarkdown(nodes)}\n`);
  }

  #capResource(content: string): string {
    if (byteLengthUtf8(content) <= MAX_EXPORT_BYTES) return content;
    const warning = "\n\n<!-- truncated: outline exceeds 5 MB export limit -->\n";
    let text = content.slice(0, Math.floor(MAX_EXPORT_BYTES / 2));
    while (byteLengthUtf8(text + warning) > MAX_EXPORT_BYTES) text = text.slice(0, Math.floor(text.length * 0.9));
    return text + warning;
  }
}

// Re-export helpers used by tests without exposing internal parsing.
export { encodeCursor };
