import type { LoroText } from "loro-crdt";
import { flattenRows } from "../model/flatten";
import type { NodeId } from "../model/types";
import type { OutlineStore } from "../store/outlineStore";

export interface SearchHit {
  id: NodeId;
  depth: number;
  text: string;
  matchIndex: number;
}

interface SearchRow {
  id: NodeId;
  depth: number;
}

/**
 * Substring search over the open outline.
 *
 * LoroText reads cost ~0.6 s for 100k nodes, so texts are mirrored into a plain
 * JS map in idle chunks after opening. Once warm, scanning 100k strings takes
 * ~10–25 ms on the main thread; a Worker would need the same cache plus a
 * structured-clone copy, so it is deliberately not used yet.
 */
export class OutlineSearch {
  readonly #store: OutlineStore;
  readonly #texts = new Map<NodeId, string>();
  readonly #unsubscribeText: () => void;
  readonly #unsubscribeStructure: () => void;
  #allRows: SearchRow[] | null = null;
  #allRowsVersion = -1;
  #ready = false;
  #warming: SearchRow[] | null = null;
  #handles: Map<NodeId, LoroText> | null = null;
  #warmIndex = 0;
  #warmVersion = -1;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #disposed = false;

  constructor(store: OutlineStore) {
    this.#store = store;
    this.#unsubscribeText = store.subscribeTextChanges((ids) => {
      if (!this.#ready && !ids.some((id) => this.#texts.has(id))) return;
      for (const id of ids) {
        if (this.#store.state.isLive(id)) this.#texts.set(id, store.getText(id));
        else this.#texts.delete(id);
      }
    });
    this.#unsubscribeStructure = store.subscribeStructure(() => {
      this.#allRows = null;
    });
  }

  /** Begin warming in small idle chunks so startup stays fast. */
  start(): void {
    if (this.#disposed || this.#ready || this.#timer !== null) return;
    this.#scheduleWarm();
  }

  #scheduleWarm(): void {
    if (this.#disposed) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#warmStep();
    }, 0);
  }

  #warmStep(): void {
    if (this.#disposed) return;
    if (this.#warming === null) {
      this.#warming = this.#allRowsFlattened();
      this.#handles = this.#store.textHandles();
      this.#warmIndex = 0;
      this.#warmVersion = this.#store.structureVersion();
    }
    const rows = this.#warming;
    const end = Math.min(rows.length, this.#warmIndex + 2000);
    for (; this.#warmIndex < end; this.#warmIndex++) {
      const id = rows[this.#warmIndex]!.id;
      if (!this.#texts.has(id)) {
        const handle = this.#handles?.get(id);
        this.#texts.set(id, handle ? handle.toString() : "");
      }
    }
    if (this.#warmIndex < rows.length) {
      this.#scheduleWarm();
      return;
    }
    this.#warming = null;
    if (this.#warmVersion !== this.#store.structureVersion()) {
      this.#handles = null;
      this.#scheduleWarm();
      return;
    }
    this.#handles = null;
    this.#ready = true;
  }

  #allRowsFlattened(): SearchRow[] {
    return flattenRows(this.#store.state, { ignoreCollapsed: true }).map((r) => ({
      id: r.id,
      depth: r.depth,
    }));
  }

  /** Finish any pending warm synchronously (first search before background warm ends). */
  warmSync(): void {
    if (this.#ready) return;
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    const version = this.#store.structureVersion();
    const rows = this.#allRowsFlattened();
    const handles = this.#store.textHandles();
    for (const row of rows) {
      if (!this.#texts.has(row.id)) {
        const handle = handles.get(row.id);
        this.#texts.set(row.id, handle ? handle.toString() : "");
      }
    }
    this.#allRows = rows;
    this.#allRowsVersion = version;
    this.#warming = null;
    this.#handles = null;
    this.#ready = true;
  }

  #ensureAllRows(): SearchRow[] {
    const version = this.#store.structureVersion();
    if (this.#allRows === null || this.#allRowsVersion !== version) {
      this.#allRows = this.#allRowsFlattened();
      this.#allRowsVersion = version;
      if (this.#ready) {
        const handles = this.#store.textHandles();
        for (const row of this.#allRows) {
          if (!this.#texts.has(row.id)) {
            const handle = handles.get(row.id);
            this.#texts.set(row.id, handle ? handle.toString() : "");
          }
        }
      }
    }
    return this.#allRows;
  }

  search(query: string): SearchHit[] {
    const needle = query.trim().toLowerCase();
    if (needle.length === 0) return [];
    if (!this.#ready) this.warmSync();
    const rows = this.#ensureAllRows();
    const hits: SearchHit[] = [];
    for (const row of rows) {
      const text = this.#texts.get(row.id) ?? "";
      const index = text.toLowerCase().indexOf(needle);
      if (index >= 0) hits.push({ id: row.id, depth: row.depth, text, matchIndex: index });
    }
    return hits;
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#unsubscribeText();
    this.#unsubscribeStructure();
    this.#texts.clear();
    this.#allRows = null;
    this.#warming = null;
    this.#handles = null;
  }
}
