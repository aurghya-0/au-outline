import type { LoroText } from "loro-crdt";
import { flattenRows } from "../model/flatten";
import { hasTag } from "../model/tags";
import { isOverdue, nextOccurrence, parseReminders, sameLocalDay } from "../model/reminders";
import type { Reminder } from "../model/reminders";
import type { NodeId, TodoStatus } from "../model/types";
import type { OutlineStore } from "../store/outlineStore";

export interface SearchHit {
  id: NodeId;
  depth: number;
  text: string;
  /** -1 for filter-only queries with no text needle. */
  matchIndex: number;
  matchLength: number;
}

export interface SearchOptions {
  /** Clock seam for `due:` queries; defaults to the current wall clock. */
  now?: () => Date;
  locale?: string;
}

export type StatusFilter = TodoStatus | "none";
export type DueFilter = "today" | "tomorrow" | "week" | "overdue";

export interface ParsedQuery {
  status: StatusFilter | null;
  hasReminder: boolean;
  due: DueFilter | null;
  tag: string | null;
  needle: string;
}

export function parseQuery(raw: string): ParsedQuery {
  const words = raw.trim().split(/\s+/).filter(Boolean);
  const out: ParsedQuery = {
    status: null,
    hasReminder: false,
    due: null,
    tag: null,
    needle: "",
  };
  const text: string[] = [];
  for (const word of words) {
    const lower = word.toLowerCase();
    if (lower.startsWith("status:")) {
      const value = lower.slice(7);
      if (value === "todo" || value === "doing" || value === "done" || value === "none") {
        out.status = value;
        continue;
      }
    } else if (lower === "has:reminder") {
      out.hasReminder = true;
      continue;
    } else if (lower.startsWith("due:")) {
      const value = lower.slice(4);
      if (value === "today" || value === "tomorrow" || value === "week" || value === "overdue") {
        out.due = value;
        continue;
      }
    } else if (lower.startsWith("tag:")) {
      const value = lower.slice(4).replace(/^#/, "");
      if (value.length > 0) {
        out.tag = value;
        continue;
      }
    }
    text.push(word);
  }
  out.needle = text.join(" ").toLowerCase();
  return out;
}

export function reminderMatchesDue(reminder: Reminder, due: DueFilter, now: Date): boolean {
  if (due === "overdue") return isOverdue(reminder, now);
  const next = reminder.recurrence === null ? reminder.due : (nextOccurrence(reminder, now)?.date ?? null);
  if (!next) return false;
  if (due === "today") return sameLocalDay(next, now);
  if (due === "tomorrow") {
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12);
    return sameLocalDay(next, tomorrow);
  }
  const delta = next.getTime() - now.getTime();
  return delta >= 0 && delta < 7 * 86_400_000;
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
  readonly #now: () => Date;
  readonly #locale: string | undefined;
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

  constructor(store: OutlineStore, options: SearchOptions = {}) {
    this.#store = store;
    this.#now = options.now ?? (() => new Date());
    this.#locale = options.locale;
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

  isReady(): boolean {
    return this.#ready;
  }

  /** Live rows with their text from the warm cache (warms synchronously if needed). */
  textEntries(): Array<{ id: NodeId; text: string }> {
    if (!this.#ready) this.warmSync();
    const rows = this.#ensureAllRows();
    const out: Array<{ id: NodeId; text: string }> = [];
    for (const row of rows) out.push({ id: row.id, text: this.#texts.get(row.id) ?? "" });
    return out;
  }

  search(query: string): SearchHit[] {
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
    if (!this.#ready) this.warmSync();
    const rows = this.#ensureAllRows();
    const now = this.#now();
    const hits: SearchHit[] = [];
    for (const row of rows) {
      if (parsed.status !== null) {
        const status = this.#store.statusOf(row.id);
        if ((parsed.status === "none" ? null : parsed.status) !== status) continue;
      }
      const text = this.#texts.get(row.id) ?? "";
      if (parsed.tag !== null && !hasTag(text, parsed.tag)) continue;
      if (parsed.hasReminder || parsed.due !== null) {
        const reminders: Reminder[] = text.includes("!")
          ? parseReminders(text, now, { locale: this.#locale })
          : [];
        if (parsed.hasReminder && reminders.length === 0) continue;
        if (parsed.due !== null && !reminders.some((r) => reminderMatchesDue(r, parsed.due!, now))) {
          continue;
        }
      }
      let matchIndex = -1;
      if (parsed.needle.length > 0) {
        matchIndex = text.toLowerCase().indexOf(parsed.needle);
        if (matchIndex < 0) continue;
      }
      hits.push({
        id: row.id,
        depth: row.depth,
        text,
        matchIndex,
        matchLength: matchIndex >= 0 ? parsed.needle.length : 0,
      });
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
