import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { HighlightKind } from "../model/highlight";
import { resolveDateTimeText } from "../model/reminders";

export interface TokenEditorProps {
  token: { kind: HighlightKind; start: number; end: number; text: string };
  onApply: (replacement: string) => void;
  onClose: () => void;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function formatDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatTime(time: { hour: number; minute: number }): string {
  return `${pad(time.hour)}:${pad(time.minute)}`;
}

export function formatTokenReplacement(date: string, time: string, reminder: boolean): string {
  const parts = [date.trim(), time.trim()].filter((p) => p.length > 0);
  if (parts.length === 0) return "";
  return `${reminder ? "!" : ""}${parts.join(" ")}`;
}

export function TokenEditor({ token, onApply, onClose }: TokenEditorProps) {
  const initial = resolveDateTimeText(token.text, new Date());
  const [date, setDate] = useState(initial.date ? formatDate(initial.date) : "");
  const [time, setTime] = useState(initial.time ? formatTime(initial.time) : "");
  const [reminder, setReminder] = useState(token.kind === "reminder" || token.text.startsWith("!"));
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLFormElement | null>(null);
  const dateRef = useRef<HTMLInputElement | null>(null);
  const timeRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    (date ? dateRef : timeRef).current?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  const submit = () => {
    const replacement = formatTokenReplacement(date, time, reminder);
    if (replacement === "" || replacement === "!") {
      setError("Choose a date or a time");
      return;
    }
    onApply(replacement);
    onClose();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const focusables = dialogRef.current?.querySelectorAll<HTMLElement>("input, button");
    if (!focusables || focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        ref={dialogRef}
        className="modal token-editor"
        role="dialog"
        aria-modal="true"
        aria-label="Edit date and time"
        onKeyDown={onKeyDown}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2>Edit {token.kind === "reminder" ? "reminder" : token.kind}</h2>
        <p className="hint token-source">{token.text}</p>
        <label className="field">
          <span>Date</span>
          <input
            ref={dateRef}
            type="date"
            name="date"
            aria-label="Date"
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setError(null);
            }}
          />
        </label>
        <label className="field">
          <span>Time</span>
          <input
            ref={timeRef}
            type="time"
            name="time"
            aria-label="Time"
            value={time}
            onChange={(e) => {
              setTime(e.target.value);
              setError(null);
            }}
          />
        </label>
        <label className="inline-check">
          <input
            type="checkbox"
            name="reminder"
            checked={reminder}
            onChange={(e) => setReminder(e.target.checked)}
          />
          <span>Reminder (prefix !)</span>
        </label>
        <p className="hint">Applying replaces the token with ISO date/time text.</p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Apply
          </button>
        </div>
      </form>
    </div>
  );
}
