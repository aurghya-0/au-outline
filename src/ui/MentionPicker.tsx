import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { Person } from "../model/people";
import type { PeopleManager } from "../people/manager";

const QUERY_ALLOWED_RE = /^[\p{L}\p{N} _.'-]*$/u;
const TRIGGER_BOUNDARY_RE = /[\s(\[{,;:]/;
const MAX_QUERY_LENGTH = 48;
const noopSubscribe = () => () => {};
const zeroRevision = () => 0;

export interface MentionTrigger {
  start: number;
  query: string;
}

/** Detect an active `@query` immediately before the caret (body coordinates). */
export function detectMentionTrigger(text: string, caret: number): MentionTrigger | null {
  if (caret < 0 || caret > text.length) return null;
  let at = -1;
  for (let i = caret - 1; i >= 0; i--) {
    const ch = text[i]!;
    if (ch === "@") {
      at = i;
      break;
    }
    if (ch === "\n" || ch === "@") return null;
    if (caret - i > MAX_QUERY_LENGTH + 1) return null;
  }
  if (at < 0) return null;
  if (at > 0 && !TRIGGER_BOUNDARY_RE.test(text[at - 1]!)) return null;
  const query = text.slice(at + 1, caret);
  if (query.length > MAX_QUERY_LENGTH || !QUERY_ALLOWED_RE.test(query)) return null;
  return { start: at, query };
}

export function filterPeople(people: readonly Person[], query: string): Person[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return people.slice(0, 8);
  const words = needle.split(/\s+/).filter(Boolean);
  return people
    .filter((person) => {
      const haystack = [person.name, person.email, person.phone, person.designation, person.relation]
        .join(" ")
        .toLowerCase();
      return words.every((word) => haystack.includes(word));
    })
    .slice(0, 8);
}

interface MentionPickerProps {
  id: string;
  query: string;
  activeIndex: number;
  options: readonly Person[];
  canCreate: boolean;
  busy: boolean;
  error: string | null;
  onActiveIndex: (index: number) => void;
  onSelect: (person: Person) => void;
  onCreate: () => void;
}

function MentionPickerList({
  id,
  query,
  activeIndex,
  options,
  canCreate,
  busy,
  error,
  onActiveIndex,
  onSelect,
  onCreate,
}: MentionPickerProps) {
  const total = options.length + (canCreate ? 1 : 0);
  if (total === 0 && !error) return null;
  return (
    <div className="mention-picker" role="listbox" id={id} aria-label="People">
      {query.trim() !== "" && options.length === 0 && (
        <div className="mention-picker-empty">No people match “{query.trim()}”</div>
      )}
      {options.map((person, index) => (
        <button
          key={person.id}
          type="button"
          id={`${id}-option-${index}`}
          role="option"
          aria-selected={activeIndex === index}
          className={`mention-option${activeIndex === index ? " active" : ""}`}
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => onActiveIndex(index)}
          onClick={() => onSelect(person)}
        >
          <span className="mention-option-name">{person.name}</span>
          {(person.designation || person.relation) && (
            <span className="mention-option-meta">
              {[person.designation, person.relation].filter(Boolean).join(" · ")}
            </span>
          )}
        </button>
      ))}
      {canCreate && (
        <button
          type="button"
          id={`${id}-option-${options.length}`}
          role="option"
          aria-selected={activeIndex === options.length}
          className={`mention-option mention-create${activeIndex === options.length ? " active" : ""}`}
          disabled={busy}
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => onActiveIndex(options.length)}
          onClick={onCreate}
        >
          <span className="mention-option-name">
            {busy ? "Creating…" : `Create “${query.trim()}”`}
          </span>
          <span className="mention-option-meta">New person in People</span>
        </button>
      )}
      {error && (
        <p className="mention-picker-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export interface UseMentionPickerOptions {
  manager: PeopleManager | null;
  bodyText: string;
  caret: number;
  readOnly: boolean;
  composing: boolean;
  onInsert: (person: Person, start: number, end: number) => void;
}

export interface UseMentionPickerResult {
  open: boolean;
  listboxId: string;
  activeOptionId: string | undefined;
  handleKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  dismiss: () => void;
  picker: ReactNode;
}

export function useMentionPicker({
  manager,
  bodyText,
  caret,
  readOnly,
  composing,
  onInsert,
}: UseMentionPickerOptions): UseMentionPickerResult {
  const listboxId = useId();
  const subscribe = manager ? manager.subscribe : noopSubscribe;
  const getRevision = manager ? manager.getRevision : zeroRevision;
  useSyncExternalStore(subscribe, getRevision);
  const trigger = useMemo(
    () => (readOnly || composing ? null : detectMentionTrigger(bodyText, caret)),
    [bodyText, caret, readOnly, composing],
  );
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const triggerKey = trigger ? `${trigger.start}:${trigger.query}` : null;
  const lastKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (triggerKey !== lastKeyRef.current) {
      lastKeyRef.current = triggerKey;
      setActiveIndex(0);
      setError(null);
      if (!trigger) setDismissedStart(null);
    }
  }, [trigger, triggerKey]);

  const open = trigger !== null && dismissedStart !== trigger.start;
  const options = trigger ? filterPeople(manager?.listPeople() ?? [], trigger.query) : [];
  const canCreate = trigger !== null && trigger.query.trim().length > 0;
  const total = options.length + (canCreate ? 1 : 0);
  const clampedActive = total === 0 ? 0 : Math.min(activeIndex, total - 1);

  const dismiss = useCallback(() => {
    if (trigger) setDismissedStart(trigger.start);
  }, [trigger]);

  const choose = useCallback(
    (index: number) => {
      if (!trigger) return;
      const person = options[index];
      if (person) {
        onInsert(person, trigger.start, caret);
        setDismissedStart(null);
        return;
      }
      if (canCreate && index === options.length && !busy && manager) {
        const name = trigger.query.trim();
        if (!name) return;
        setBusy(true);
        setError(null);
        void manager
          .createPerson({ name })
          .then((created) => {
            onInsert(created, trigger.start, caret);
            setDismissedStart(null);
          })
          .catch((err) => {
            setError(err instanceof Error ? err.message : String(err));
          })
          .finally(() => setBusy(false));
      }
    },
    [busy, canCreate, caret, manager, onInsert, options, trigger],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!open) return false;
      if (event.nativeEvent.isComposing || event.keyCode === 229) return false;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
        return true;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((index) => (total > 0 ? (index + 1) % total : 0));
        return true;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((index) => (total > 0 ? (index - 1 + total) % total : 0));
        return true;
      }
      if (event.key === "Enter" && total > 0) {
        event.preventDefault();
        choose(clampedActive);
        return true;
      }
      return false;
    },
    [choose, clampedActive, dismiss, open, total],
  );

  return {
    open,
    listboxId,
    activeOptionId: open && total > 0 ? `${listboxId}-option-${clampedActive}` : undefined,
    handleKeyDown,
    dismiss,
    picker: open && trigger ? (
      <MentionPickerList
        id={listboxId}
        query={trigger.query}
        activeIndex={clampedActive}
        options={options}
        canCreate={canCreate}
        busy={busy}
        error={error}
        onActiveIndex={setActiveIndex}
        onSelect={(person) => choose(options.indexOf(person))}
        onCreate={() => choose(options.length)}
      />
    ) : null,
  };
}
