import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";

interface SettingsProps {
  syncUrl: string;
  tokenPresent: boolean;
  onSave: (url: string, token: string) => Promise<void>;
  onSyncNow: (url: string, token: string) => Promise<void>;
  onCleanLocal?: () => Promise<string>;
  onCleanRemote?: () => Promise<string>;
  onClose: () => void;
}

export function Settings({
  syncUrl,
  tokenPresent,
  onSave,
  onSyncNow,
  onCleanLocal,
  onCleanRemote,
  onClose,
}: SettingsProps) {
  const [url, setUrl] = useState(syncUrl);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const urlRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    urlRef.current?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const focusables = formRef.current?.querySelectorAll<HTMLElement>(
      "input, select, textarea, button, [href]",
    );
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

  const runCleanup = async (kind: "local" | "remote") => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = kind === "local" ? await onCleanLocal?.() : await onCleanRemote?.();
      setMessage(result ?? "Done");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const run = async (action: "save" | "sync") => {
    setBusy(true);
    setError(null);
    try {
      if (action === "save") {
        await onSave(url, token);
      } else {
        await onSyncNow(url, token);
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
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
        ref={formRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Sync settings"
        onKeyDown={onKeyDown}
        onSubmit={(e) => {
          e.preventDefault();
          void run("save");
        }}
      >
        <h2>Sync settings</h2>
        <label className="field">
          <span>Server URL</span>
          <input
            ref={urlRef}
            type="url"
            name="syncUrl"
            aria-label="Sync server URL"
            placeholder="https://au-outline-sync.example.workers.dev"
            value={url}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            onChange={(e) => {
              setUrl(e.target.value);
              setError(null);
            }}
          />
        </label>
        <label className="field">
          <span>Access token</span>
          <input
            type="password"
            name="token"
            aria-label="Sync token"
            placeholder={tokenPresent ? "Saved in keychain — leave blank to keep" : "Worker AUTH_TOKEN"}
            value={token}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            onChange={(e) => {
              setToken(e.target.value);
              setError(null);
            }}
          />
        </label>
        <p className="hint">
          Use an https:// URL (http:// is allowed only for localhost). The token goes into the
          operating system keychain, never into settings files. Leave the URL empty to turn sync
          off. {tokenPresent ? "A token is saved." : "No token saved yet."}
        </p>
        {(onCleanLocal || onCleanRemote) && (
          <div className="maintenance-row">
            {onCleanLocal && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void runCleanup("local")}
              >
                Clean deleted rows locally
              </button>
            )}
            {onCleanRemote && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void runCleanup("remote")}
              >
                Clean remote storage
              </button>
            )}
          </div>
        )}
        {message && (
          <p className="hint" role="status">
            {message}
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void run("sync")}
          >
            Sync now
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </div>
  );
}
