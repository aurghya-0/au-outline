import { LoroDoc, LoroMap, UndoManager } from "loro-crdt";
import type { LoroEventBatch, VersionVector } from "loro-crdt";
import { newPersonId } from "../model/mentions";
import {
  newPersonRecord,
  parseNameState,
  parseTombstone,
  validatePersonFields,
} from "../model/people";
import type { Person, PersonInput, PersonNameState, PersonTombstone } from "../model/people";

export interface RenameOperation {
  personId: string;
  opId: string;
  deviceId: string;
  fromName: string;
  toName: string;
  at: number;
}

export interface PersonUpdateResult {
  person: Person;
  rename: RenameOperation | null;
}

function newOperationId(): string {
  return newPersonId().replace(/^p_/, "op_");
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Account-scoped Loro people document. Root `people` holds one mergeable map per
 * immutable random person id so independent offline edits to different people or
 * different fields merge. Root `tombstones` permanently suppresses deleted ids.
 */
export class PeopleStore {
  readonly doc: LoroDoc;
  readonly #people: LoroMap;
  readonly #tombstones: LoroMap;
  readonly #meta: LoroMap;
  readonly #undo: UndoManager;
  readonly #listeners = new Set<() => void>();
  readonly #unsubscribe: () => void;
  #peopleView = new Map<string, Person>();
  #tombstoneView = new Map<string, PersonTombstone>();
  #revision = 0;

  private constructor(doc: LoroDoc) {
    this.doc = doc;
    this.#people = doc.getMap("people");
    this.#tombstones = doc.getMap("tombstones");
    this.#meta = doc.getMap("meta");
    this.#undo = new UndoManager(doc, { mergeInterval: 0, maxUndoSteps: 200 });
    this.#unsubscribe = doc.subscribe((batch) => this.#onEvents(batch));
    this.#rebuild();
  }

  static create(): PeopleStore {
    const store = new PeopleStore(new LoroDoc());
    store.#meta.set("version", 1);
    store.doc.commit();
    return store;
  }

  static empty(): PeopleStore {
    return new PeopleStore(new LoroDoc());
  }

  static load(snapshot: Uint8Array): PeopleStore {
    return new PeopleStore(LoroDoc.fromSnapshot(snapshot));
  }

  close(): void {
    this.#unsubscribe();
    this.#listeners.clear();
  }

  #rebuild(): void {
    const people: Record<string, unknown> = asRecord(this.#people.toJSON());
    const tombstonesRaw: Record<string, unknown> = asRecord(this.#tombstones.toJSON());
    const tombstones = new Map<string, PersonTombstone>();
    for (const [id, raw] of Object.entries(tombstonesRaw)) {
      const tombstone = parseTombstone(raw, id);
      if (tombstone) tombstones.set(id, tombstone);
    }
    const view = new Map<string, Person>();
    for (const [id, rawValue] of Object.entries(people)) {
      if (tombstones.has(id)) continue;
      const raw = asRecord(rawValue);
      const createdAt = typeof raw.createdAt === "number" ? raw.createdAt : 0;
      const nameState = parseNameState(raw.name, "", createdAt);
      const fields = validatePersonFields({
        name: nameState.value,
        email: asString(raw.email),
        phone: asString(raw.phone),
        designation: asString(raw.designation),
        relation: asString(raw.relation),
        notes: asString(raw.notes),
      });
      if (!fields.ok) continue;
      view.set(id, {
        id,
        ...fields.fields,
        createdAt,
        updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : createdAt,
        nameState,
      });
    }
    this.#peopleView = view;
    this.#tombstoneView = tombstones;
  }

  #onEvents(batch: LoroEventBatch): void {
    if (batch.events.length === 0) return;
    this.#rebuild();
    this.#revision++;
    for (const fn of [...this.#listeners]) fn();
  }

  subscribe(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  revision(): number {
    return this.#revision;
  }

  getPerson(id: string): Person | null {
    return this.#peopleView.get(id) ?? null;
  }

  getTombstone(id: string): PersonTombstone | null {
    return this.#tombstoneView.get(id) ?? null;
  }

  isTombstoned(id: string): boolean {
    return this.#tombstoneView.has(id);
  }

  listPeople(): Person[] {
    return [...this.#peopleView.values()].sort(
      (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id),
    );
  }

  createPerson(
    input: PersonInput,
    deviceId = "local",
    now = Date.now(),
  ): Person {
    const checked = validatePersonFields(input);
    if (!checked.ok) throw new Error(checked.error);
    const record = newPersonRecord(checked.fields, deviceId, now);
    const nested = this.#people.ensureMergeableMap(record.id);
    nested.set("name", JSON.stringify(record.nameState));
    nested.set("email", record.email);
    nested.set("phone", record.phone);
    nested.set("designation", record.designation);
    nested.set("relation", record.relation);
    nested.set("notes", record.notes);
    nested.set("createdAt", record.createdAt);
    nested.set("updatedAt", record.updatedAt);
    this.doc.commit();
    return this.getPerson(record.id) ?? record;
  }

  updatePerson(
    id: string,
    input: PersonInput,
    deviceId = "local",
    now = Date.now(),
  ): PersonUpdateResult | null {
    const current = this.getPerson(id);
    if (!current) return null;
    const checked = validatePersonFields(input, {
      name: current.name,
      email: current.email,
      phone: current.phone,
      designation: current.designation,
      relation: current.relation,
      notes: current.notes,
    });
    if (!checked.ok) throw new Error(checked.error);
    const next = checked.fields;
    const nested = this.#people.get(id);
    if (!(nested instanceof LoroMap)) return null;
    let changed = false;
    let rename: RenameOperation | null = null;
    if (next.name !== current.name) {
      const nameState: PersonNameState = {
        value: next.name,
        opId: newOperationId(),
        deviceId,
        previous: current.name,
        updatedAt: now,
      };
      nested.set("name", JSON.stringify(nameState));
      rename = {
        personId: id,
        opId: nameState.opId,
        deviceId,
        fromName: current.name,
        toName: next.name,
        at: now,
      };
      changed = true;
    }
    for (const key of ["email", "phone", "designation", "relation", "notes"] as const) {
      if (next[key] !== current[key]) {
        nested.set(key, next[key]);
        changed = true;
      }
    }
    if (!changed) return { person: current, rename: null };
    nested.set("updatedAt", now);
    this.doc.commit();
    return {
      person: this.getPerson(id) ?? { ...current, ...next, updatedAt: now },
      rename,
    };
  }

  /** Tombstone the person; their nested map is removed but preserved by Loro for undo/merge. */
  deletePerson(id: string, deviceId = "local", now = Date.now()): PersonTombstone | null {
    const current = this.getPerson(id);
    if (!current) return null;
    const tombstone: PersonTombstone = {
      personId: id,
      name: current.name,
      deletedAt: now,
      opId: newOperationId(),
      deviceId,
    };
    this.#tombstones.set(id, JSON.stringify(tombstone));
    this.#people.delete(id);
    this.doc.commit();
    return this.getTombstone(id) ?? tombstone;
  }

  undo(): boolean {
    const ok = this.#undo.undo();
    if (ok) this.doc.commit();
    return ok;
  }

  redo(): boolean {
    const ok = this.#undo.redo();
    if (ok) this.doc.commit();
    return ok;
  }

  save(): Uint8Array {
    this.doc.commit();
    return this.doc.export({ mode: "snapshot" });
  }

  versionVector(): VersionVector {
    return this.doc.oplogVersion();
  }

  hasChangesSince(from: VersionVector): boolean {
    this.doc.commit();
    const current = this.doc.oplogVersion().toJSON();
    const previous = from.toJSON();
    if (current.size !== previous.size) return true;
    for (const [peer, counter] of current) {
      if (previous.get(peer) !== counter) return true;
    }
    return false;
  }

  exportUpdate(from?: VersionVector): Uint8Array {
    this.doc.commit();
    return from === undefined
      ? this.doc.export({ mode: "update" })
      : this.doc.export({ mode: "update", from });
  }

  importUpdate(bytes: Uint8Array): void {
    this.doc.import(bytes);
  }

  importUpdates(updates: readonly Uint8Array[]): void {
    if (updates.length === 0) return;
    this.doc.importBatch(updates as Uint8Array[]);
  }
}
