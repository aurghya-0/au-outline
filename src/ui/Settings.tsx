import { useEffect, useState } from "react";

interface SettingsProps {
  syncUrl: string;
  tokenPresent: boolean;
  onSave: (url: string, token: string) => Promise<void>;
  onSyncNow: (url: string, token: string) => Promise<void>;
  onClose: () => void;
}

export function Settings({ syncUrl, tokenPresent, onSave, onSyncNow, onClose }: SettingsProps) {
  const [url, setUrl] = useState(syncUrl);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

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
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Sync settings"
        onSubmit={(e) => {
          e.preventDefault();
          void run("save");
        }}
      >
        <h2>Sync settings</h2>
        <label className="field">
          <span>Server URL</span>
          <input
            type="url"
            name="syncUrl"
            aria-label="Sync server URL"
            placeholder="https://au-outline-sync.example.workers.dev"
            value={url}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            onChange={(e) => setUrl(e.target.value)}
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
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        <p className="hint">
          The token goes into the operating system keychain, never into settings files.
          {" "}Leave the URL empty to turn sync off. {tokenPresent ? "A token is saved." : "No token saved yet."}
        </p>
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
