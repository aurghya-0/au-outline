import { flattenRows } from "../model/flatten";
import { parseReminders } from "../model/reminders";
import { hasTag } from "../model/tags";
import type { NodeId, TodoStatus } from "../model/types";
import type { OutlineIndexEntry } from "../persistence";
import { openStore } from "../persistence";
import type { OutlineStorage } from "../persistence";
import type { OutlineStore } from "../store/outlineStore";
import { parseQuery, reminderMatchesDue } from "./search";
import type { ParsedQuery } from "./search";

export interface GlobalSearchHit {
  outlineId: string;
  outlineTitle: string;
  nodeId: NodeId;
  depth: number;
  text: string;
  breadcrumb: string[];
  matchIndex: number;
  matchLength: number;
}

export interface GlobalSearchOptions {
  now?: () => Date;
  locale?: string;
  limit?: number;
}

interface IndexNode {
  id: NodeId;
  parentId: NodeId | null;
  depth: number;
  text: string;
  status: TodoStatus | null;
}

interface OutlineDoc {
  outlineId: string;
  title: string;
  order: NodeId[];
  nodes: Map<NodeId, IndexNode>;
}

function extractDoc(store: OutlineStore, outlineId: string, title: string): OutlineDoc {
  const rows = flattenRows(store.state, { ignoreCollapsed: true });
  const handles = store.textHandles();
  const nodes = new Map<NodeId, IndexNode>();
  const order: NodeId[] = [];
  for (const row of rows) {
    const node = store.state.nodes.get(row.id);
    const handle = handles.get(row.id);
    nodes.set(row.id, {
      id: row.id,
      parentId: node ? node.parentId : null,
      depth: row.depth,
      text: handle ? handle.toString() : "",
      status: store.state.status.get(row.id) ?? null,
    });
    order.push(row.id);
  }
  return { outlineId, title, order, nodes };
}

function breadcrumbOf(doc: OutlineDoc, id: NodeId): string[] {
  const out: string[] = [];
  let cur = doc.nodes.get(id)?.parentId ?? null;
  const seen = new Set<NodeId>();
  while (cur !== null && !seen.has(cur) && out.length < 32) {
    seen.add(cur);
    const node = doc.nodes.get(cur);
    if (!node) break;
    const text = node.text.replace(/\s+/g, " ").trim();
    out.push(text.length > 80 ? `${text.slice(0, 77)}…` : text || "(empty)");
    cur = node.parentId;
  }
  return out.reverse();
}

function matchesQuery(
  node: IndexNode,
  parsed: ParsedQuery,
  now: Date,
  locale: string | undefined,
): { matchIndex: number } | null {
  if (parsed.status !== null && (parsed.status === "none" ? null : parsed.status) !== node.status) {
    return null;
  }
  const text = node.text;
  if (parsed.tag !== null && !hasTag(text, parsed.tag)) return null;
  if (parsed.hasReminder || parsed.due !== null) {
    const reminders = text.includes("!") ? parseReminders(text, now, { locale }) : [];
    if (parsed.hasReminder && reminders.length === 0) return null;
    if (parsed.due !== null && !reminders.some((r) => reminderMatchesDue(r, parsed.due!, now))) {
      return null;
    }
  }
  if (parsed.needle.length > 0) {
    const matchIndex = text.toLowerCase().indexOf(parsed.needle);
    return matchIndex < 0 ? null : { matchIndex };
  }
  return { matchIndex: -1 };
}

interface LiveOutline {
  id: string;
  store: OutlineStore;
  doc: OutlineDoc | null;
  dirty: boolean;
  texts: Map<NodeId, string> | null;
  unsubscribe: Array<() => void>;
}

/**
 * Lazy, rebuildable search over all local outlines. The open outline is refreshed
 * from its live store events; other outlines load from persisted snapshots/logs on
 * first use and stay cached until invalidated.
 */
export class GlobalSearchIndex {
  readonly #storage: OutlineStorage;
  readonly #entries: () => OutlineIndexEntry[];
  readonly #docs = new Map<string, OutlineDoc>();
  readonly #loading = new Map<string, Promise<OutlineDoc | null>>();
  #live: LiveOutline | null = null;
  #titles = new Map<string, string>();

  constructor(storage: OutlineStorage, entries: () => OutlineIndexEntry[]) {
    this.#storage = storage;
    this.#entries = entries;
  }

  attachLive(id: string, store: OutlineStore): void {
    this.detachLive();
    const live: LiveOutline = {
      id,
      store,
      doc: null,
      dirty: true,
      texts: null,
      unsubscribe: [],
    };
    live.unsubscribe.push(
      store.subscribeTextChanges((ids) => {
        if (live.texts) {
          for (const nodeId of ids) {
            if (store.state.isLive(nodeId)) live.texts.set(nodeId, store.getText(nodeId));
            else live.texts.delete(nodeId);
          }
        }
        if (live.doc) {
          for (const nodeId of ids) {
            const node = live.doc.nodes.get(nodeId);
            if (!node) continue;
            if (store.state.isLive(nodeId)) node.text = store.getText(nodeId);
            else live.doc.nodes.delete(nodeId);
          }
        } else {
          live.dirty = true;
        }
      }),
      store.subscribeStructure(() => {
        live.dirty = true;
      }),
    );
    this.#live = live;
    this.#docs.delete(id);
  }

  detachLive(): void {
    const live = this.#live;
    if (!live) return;
    for (const fn of live.unsubscribe) fn();
    // Storage is the source of truth once this outline stops being live.
    this.#docs.delete(live.id);
    this.#live = null;
  }

  invalidate(id: string): void {
    this.#docs.delete(id);
    this.#loading.delete(id);
  }

  clear(): void {
    this.detachLive();
    this.#docs.clear();
    this.#loading.clear();
  }

  #refreshLive(): void {
    const live = this.#live;
    if (!live) return;
    if (!live.texts) {
      const handles = live.store.textHandles();
      live.texts = new Map();
      for (const [id, handle] of handles) live.texts.set(id, handle.toString());
    }
    if (live.doc && !live.dirty) return;
    const rows = flattenRows(live.store.state, { ignoreCollapsed: true });
    const nodes = new Map<NodeId, IndexNode>();
    const order: NodeId[] = [];
    for (const row of rows) {
      const stateNode = live.store.state.nodes.get(row.id);
      let text = live.texts.get(row.id);
      if (text === undefined) {
        text = live.store.getText(row.id);
        live.texts.set(row.id, text);
      }
      nodes.set(row.id, {
        id: row.id,
        parentId: stateNode ? stateNode.parentId : null,
        depth: row.depth,
        text,
        status: live.store.state.status.get(row.id) ?? null,
      });
      order.push(row.id);
    }
    live.doc = {
      outlineId: live.id,
      title: live.store.title(),
      order,
      nodes,
    };
    live.dirty = false;
  }

  async #docFor(entry: OutlineIndexEntry): Promise<OutlineDoc | null> {
    if (this.#live?.id === entry.id) {
      this.#refreshLive();
      const doc = this.#live?.doc;
      if (doc) doc.title = entry.title;
      return doc ?? null;
    }
    const cached = this.#docs.get(entry.id);
    if (cached) {
      cached.title = entry.title;
      return cached;
    }
    const pending = this.#loading.get(entry.id);
    if (pending) return pending;
    const load = (async () => {
      let store: OutlineStore | null = null;
      try {
        store = await openStore(entry.id, this.#storage);
        const doc = extractDoc(store, entry.id, entry.title);
        this.#docs.set(entry.id, doc);
        return doc;
      } catch {
        return null;
      } finally {
        store?.close();
        this.#loading.delete(entry.id);
      }
    })();
    this.#loading.set(entry.id, load);
    return load;
  }

  async search(query: string, options: GlobalSearchOptions = {}): Promise<GlobalSearchHit[]> {
    const parsed = parseQuery(query);
    if (
      parsed.needle.length === 0 &&
      !parsed.status &&
      !parsed.hasReminder &&
      !parsed.due &&
      !parsed.tag
    ) {
      return [];
    }
    const entries = this.#entries();
    const present = new Set(entries.map((e) => e.id));
    for (const id of [...this.#docs.keys()]) if (!present.has(id)) this.#docs.delete(id);
    this.#titles = new Map(entries.map((e) => [e.id, e.title]));
    const now = (options.now ?? (() => new Date()))();
    const locale = options.locale;
    const limit = options.limit ?? 500;
    const hits: GlobalSearchHit[] = [];
    for (const entry of entries) {
      if (hits.length >= limit) break;
      const doc = await this.#docFor(entry);
      if (!doc) continue;
      for (const id of doc.order) {
        if (hits.length >= limit) break;
        const node = doc.nodes.get(id);
        if (!node) continue;
        const match = matchesQuery(node, parsed, now, locale);
        if (!match) continue;
        hits.push({
          outlineId: entry.id,
          outlineTitle: this.#titles.get(entry.id) ?? entry.title,
          nodeId: id,
          depth: node.depth,
          text: node.text,
          breadcrumb: breadcrumbOf(doc, id),
          matchIndex: match.matchIndex,
          matchLength: match.matchIndex >= 0 ? parsed.needle.length : 0,
        });
      }
    }
    return hits;
  }
}

