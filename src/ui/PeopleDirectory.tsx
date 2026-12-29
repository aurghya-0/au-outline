import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Person, PersonFields, PersonInput } from "../model/people";
import type { PeopleManager } from "../people/manager";
import type { MentionQueueItem } from "../people/queue";
import { Icon } from "./Icon";

interface PeopleDirectoryProps {
  manager: PeopleManager | null;
  initialPersonId?: string;
  initialNewName?: string;
  onClose: () => void;
}

type Selection = { kind: "none" } | { kind: "new"; name: string } | { kind: "edit"; id: string };

const EMPTY_FORM: PersonFields = {
  name: "",
  email: "",
  phone: "",
  designation: "",
  relation: "",
  notes: "",
};

function formFromPerson(person: Person): PersonFields {
  return {
    name: person.name,
    email: person.email,
    phone: person.phone,
    designation: person.designation,
    relation: person.relation,
    notes: person.notes,
  };
}

function syncText(manager: PeopleManager): string {
  const status = manager.getStatus();
  if (status.phase === "local") return "Local only";
  if (status.phase === "synced") return "People synced";
  if (status.phase === "syncing") return "Syncing people…";
  if (status.phase === "pending") return `People sync pending ${status.pending}`;
  if (status.error) return `Sync offline — ${status.error}`;
  return "People sync offline";
}

function queueStatusText(item: MentionQueueItem): string {
  if (item.status === "blocked") return item.error ?? "Waiting for writable outline";
  if (item.status === "failed") return `Retry needed — ${item.error ?? "update failed"}`;
  return "Pending";
}

export function PeopleDirectory({
  manager,
  initialPersonId,
  initialNewName,
  onClose,
}: PeopleDirectoryProps) {
  const subscribe = useCallback(
    manager ? manager.subscribe : () => () => {},
    [manager],
  );
  const getRevision = useCallback(manager ? manager.getRevision : () => 0, [manager]);
  useSyncExternalStore(subscribe, getRevision);
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<Selection>(() =>
    initialPersonId
      ? { kind: "edit", id: initialPersonId }
      : initialNewName
        ? { kind: "new", name: initialNewName }
        : { kind: "none" },
  );
  const [form, setForm] = useState<PersonFields>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const people = manager?.listPeople() ?? [];
  const editing = selection.kind === "edit" ? manager?.getPerson(selection.id) ?? null : null;
  const queue = manager?.queueItems() ?? [];
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return people;
    return people.filter((person) =>
      [person.name, person.email, person.phone, person.designation, person.relation, person.notes]
        .join(" ")
        .toLowerCase()
        .includes(needle),
    );
  }, [people, query]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    searchRef.current?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    if (selection.kind === "new") {
      setForm({ ...EMPTY_FORM, name: selection.name });
      setFormError(null);
      setConfirmDelete(false);
      return;
    }
    if (selection.kind === "edit") {
      const person = manager?.getPerson(selection.id) ?? null;
      if (person) {
        setForm(formFromPerson(person));
        setFormError(null);
        setConfirmDelete(false);
      }
    }
  }, [manager, selection]);

  const selectNew = (name = "") => {
    setSelection({ kind: "new", name });
    setForm({ ...EMPTY_FORM, name });
    setFormError(null);
    setConfirmDelete(false);
  };
  const selectPerson = (id: string) => {
    setSelection({ kind: "edit", id });
    setConfirmDelete(false);
    setFormError(null);
  };

  const updateField = (key: keyof PersonFields, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const save = async (event?: { preventDefault(): void }) => {
    event?.preventDefault();
    if (!manager || busy) return;
    setBusy(true);
    setFormError(null);
    try {
      const input: PersonInput = { ...form };
      if (selection.kind === "edit") {
        const updated = await manager.updatePerson(selection.id, input);
        setSelection({ kind: "edit", id: updated.id });
      } else {
        const created = await manager.createPerson(input);
        setSelection({ kind: "edit", id: created.id });
      }
      setConfirmDelete(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const deleteConfirmed = async () => {
    if (!manager || selection.kind !== "edit" || busy) return;
    setBusy(true);
    setFormError(null);
    try {
      await manager.deletePerson(selection.id);
      setConfirmDelete(false);
      setSelection({ kind: "none" });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
      "button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled)",
    );
    if (!focusables || focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal people-modal"
        role="dialog"
        aria-modal="true"
        aria-label="People"
        onKeyDown={onKeyDown}
      >
        <div className="people-head">
          <div>
            <h2>People</h2>
            <p className="hint">
              Private to your account. Mentions carry only an opaque id and display name.
            </p>
          </div>
          <div className="people-head-actions">
            {manager && <span className="people-sync-badge">{syncText(manager)}</span>}
            <button type="button" className="people-close" aria-label="Close People" onClick={onClose}>
              <Icon name="close" size={16} />
            </button>
          </div>
        </div>

        {!manager ? (
          <p className="people-loading" role="status">
            Loading people directory…
          </p>
        ) : (
          <div className="people-layout">
            <section className="people-list-pane" aria-label="Directory">
              <div className="people-search-row">
                <input
                  ref={searchRef}
                  className="people-search"
                  type="search"
                  aria-label="Search people"
                  placeholder="Search name, email, phone…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                <button type="button" className="people-add" onClick={() => selectNew()}>
                  <Icon name="plus" size={14} />
                  <span>Add person</span>
                </button>
              </div>
              {filtered.length === 0 ? (
                <p className="people-empty">
                  {people.length === 0
                    ? "No people yet. Add someone or type @ in a note."
                    : "No people match this search."}
                </p>
              ) : (
                <ul className="people-list">
                  {filtered.map((person) => (
                    <li key={person.id}>
                      <button
                        type="button"
                        className={`people-list-item${
                          selection.kind === "edit" && selection.id === person.id ? " active" : ""
                        }`}
                        onClick={() => selectPerson(person.id)}
                      >
                        <span className="people-list-name">{person.name}</span>
                        {(person.designation || person.relation || person.email) && (
                          <span className="people-list-meta">
                            {[person.designation, person.relation, person.email]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="people-detail-pane" aria-label="Person profile">
              {selection.kind === "none" ? (
                <div className="people-overview">
                  <h3>Private directory</h3>
                  <p>
                    Type <code>@</code> in an editable row or page title to find someone or create a
                    new person. Renames and deletions queue mention updates across your writable
                    outlines.
                  </p>
                  <p className="people-privacy-note">
                    When end-to-end encryption is off, the sync server stores profile fields in
                    plaintext. Browser-local storage is not encrypted at rest.
                  </p>
                </div>
              ) : (
                <form className="people-form" onSubmit={(event) => void save(event)}>
                  <h3>{selection.kind === "new" ? "Add person" : editing ? `Edit ${editing.name}` : "Person"}</h3>
                  {formError && (
                    <p className="people-form-error" role="alert">
                      {formError}
                    </p>
                  )}
                  <label className="people-field">
                    <span>Name</span>
                    <input
                      aria-label="Name"
                      value={form.name}
                      maxLength={120}
                      onChange={(event) => updateField("name", event.target.value)}
                      autoComplete="off"
                    />
                  </label>
                  <div className="people-field-grid">
                    <label className="people-field">
                      <span>Email</span>
                      <input
                        aria-label="Email"
                        type="email"
                        value={form.email}
                        maxLength={254}
                        onChange={(event) => updateField("email", event.target.value)}
                        autoComplete="off"
                      />
                    </label>
                    <label className="people-field">
                      <span>Phone</span>
                      <input
                        aria-label="Phone"
                        type="tel"
                        value={form.phone}
                        maxLength={40}
                        onChange={(event) => updateField("phone", event.target.value)}
                        autoComplete="off"
                      />
                    </label>
                    <label className="people-field">
                      <span>Designation</span>
                      <input
                        aria-label="Designation"
                        value={form.designation}
                        maxLength={100}
                        onChange={(event) => updateField("designation", event.target.value)}
                        autoComplete="off"
                      />
                    </label>
                    <label className="people-field">
                      <span>Relation</span>
                      <input
                        aria-label="Relation"
                        value={form.relation}
                        maxLength={80}
                        onChange={(event) => updateField("relation", event.target.value)}
                        autoComplete="off"
                      />
                    </label>
                  </div>
                  <label className="people-field">
                    <span>Notes</span>
                    <textarea
                      aria-label="Notes"
                      rows={3}
                      value={form.notes}
                      maxLength={4000}
                      onChange={(event) => updateField("notes", event.target.value)}
                    />
                  </label>
                  <div className="modal-actions people-form-actions">
                    {selection.kind === "edit" && (
                      <button
                        type="button"
                        className="share-remove people-delete"
                        disabled={busy}
                        onClick={() => setConfirmDelete(true)}
                      >
                        Delete person
                      </button>
                    )}
                    <button type="button" onClick={() => setSelection({ kind: "none" })} disabled={busy}>
                      Cancel
                    </button>
                    <button type="submit" className="primary" disabled={busy}>
                      {busy ? "Saving…" : selection.kind === "new" ? "Create person" : "Save"}
                    </button>
                  </div>
                  {confirmDelete && selection.kind === "edit" && (
                    <div className="people-delete-confirm" role="alertdialog" aria-label="Confirm delete person">
                      <p>
                        Delete “{editing?.name ?? form.name}”? Mentions keep this name as unlinked
                        text in your outlines.
                      </p>
                      <div className="modal-actions">
                        <button type="button" onClick={() => setConfirmDelete(false)} disabled={busy}>
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="primary"
                          disabled={busy}
                          onClick={() => void deleteConfirmed()}
                        >
                          Delete person
                        </button>
                      </div>
                    </div>
                  )}
                </form>
              )}
            </section>
          </div>
        )}

        {manager && (
          <section className="people-queue" aria-label="Mention updates">
            <div className="people-queue-head">
              <h3>Mention updates</h3>
              {queue.length > 0 && (
                <button
                  type="button"
                  className="people-retry"
                  onClick={() => void manager.processQueue()}
                >
                  Retry updates
                </button>
              )}
            </div>
            {queue.length === 0 ? (
              <p className="hint">No pending mention updates.</p>
            ) : (
              <ul className="people-queue-list">
                {queue.map((item) => (
                  <li key={`${item.personId}:${item.outlineId}`} className={`people-queue-item is-${item.status}`}>
                    <span className="people-queue-text">
                      <strong>{item.action === "delete" ? "Unlink" : "Rename"} {item.targetName}</strong>{" "}
                      in {item.outlineTitle || "outline"}: {queueStatusText(item)}
                    </span>
                    <button
                      type="button"
                      className="people-queue-dismiss"
                      aria-label={`Dismiss update for ${item.targetName} in ${item.outlineTitle || "outline"}`}
                      onClick={() => manager.dismissQueueItem(`${item.personId}:${item.outlineId}`)}
                    >
                      Dismiss
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
