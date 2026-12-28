import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";

interface SettingsProps {
  syncUrl: string;
  tokenPresent: boolean;
  encryptionEnabled: boolean;
  encryptionUnlocked: boolean;
  hiddenRemoteIds?: string[];
  onSave: (url: string, token: string) => Promise<void>;
  onSyncNow: (url: string, token: string) => Promise<void>;
  onSignIn: (url: string) => Promise<void>;
  onRevokeToken: (url: string) => Promise<void>;
  onCleanLocal?: () => Promise<string>;
  onCleanRemote?: () => Promise<string>;
  onDeleteRemote?: () => Promise<string>;
  onUnhideRemote?: (id: string) => Promise<void>;
  onSetupEncryption: (passphrase: string) => Promise<string>;
  onUnlockEncryption: (passphrase: string) => Promise<void>;
  onUseRecoveryKey: (code: string, passphrase: string) => Promise<void>;
  onChangePassphrase: (oldPassphrase: string, newPassphrase: string) => Promise<void>;
  onLockEncryption: () => Promise<void>;
  onClose: () => void;
}

export function Settings({
  syncUrl,
  tokenPresent,
  encryptionEnabled,
  encryptionUnlocked,
  hiddenRemoteIds = [],
  onSave,
  onSyncNow,
  onSignIn,
  onRevokeToken,
  onCleanLocal,
  onCleanRemote,
  onDeleteRemote,
  onUnhideRemote,
  onSetupEncryption,
  onUnlockEncryption,
  onUseRecoveryKey,
  onChangePassphrase,
  onLockEncryption,
  onClose,
}: SettingsProps) {
  const [url, setUrl] = useState(syncUrl);
  const [token, setToken] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [newPassphrase, setNewPassphrase] = useState("");
  const [recovery, setRecovery] = useState("");
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [confirmRemoteDelete, setConfirmRemoteDelete] = useState(false);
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

  const runEncryption = async (action: "setup" | "unlock" | "recovery" | "change" | "lock") => {
    setBusy(true);
    setError(null);
    setMessage(null);
    setRecoveryCode(null);
    try {
      if (action === "setup") {
        const code = await onSetupEncryption(passphrase);
        setRecoveryCode(code);
        setMessage("Encryption enabled. Save this recovery key to unlock other devices.");
        setPassphrase("");
        setNewPassphrase("");
      } else if (action === "unlock") {
        await onUnlockEncryption(passphrase);
        setMessage("Encryption unlocked");
        setPassphrase("");
        setNewPassphrase("");
      } else if (action === "recovery") {
        await onUseRecoveryKey(recovery, passphrase);
        setMessage("Recovery key imported");
        setRecovery("");
        setPassphrase("");
        setNewPassphrase("");
      } else if (action === "change") {
        await onChangePassphrase(passphrase, newPassphrase);
        setMessage("Passphrase changed");
        setPassphrase("");
        setNewPassphrase("");
      } else {
        await onLockEncryption();
        setMessage("Encryption locked");
        setPassphrase("");
        setNewPassphrase("");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const runAccount = async (action: "signin" | "revoke" | "delete-remote" | "unhide", id?: string) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (action === "signin") {
        await onSignIn(url);
        setMessage("Signed in; token saved to the keychain");
      } else if (action === "revoke") {
        await onRevokeToken(url);
        setMessage("Token revoked");
      } else if (action === "delete-remote") {
        const result = await onDeleteRemote?.();
        setConfirmRemoteDelete(false);
        setMessage(result ?? "Remote outline deleted");
      } else if (id) {
        await onUnhideRemote?.(id);
        setMessage("Remote outline restored");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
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
        <div className="maintenance-row">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void runAccount("signin")}
          >
            Sign in with GitHub
          </button>
          {tokenPresent && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void runAccount("revoke")}
            >
              Revoke token
            </button>
          )}
        </div>
        <section className="encryption-section" aria-label="Sync encryption">
          <h3>Encryption</h3>
          <p className="hint">
            {encryptionEnabled
              ? encryptionUnlocked
                ? "End-to-end encryption is enabled and unlocked. Remote blobs are encrypted with your key."
                : "End-to-end encryption is enabled but locked. Unlock it to sync."
              : "Optional end-to-end encryption for remote sync blobs. Enable it before syncing; existing unencrypted remote blobs stay readable until rewritten."}
          </p>
          {!encryptionEnabled && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void runEncryption("setup")}
            >
              Enable encryption
            </button>
          )}
          {encryptionEnabled && encryptionUnlocked && (
            <div className="maintenance-row">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void runEncryption("change")}
              >
                Change passphrase
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void runEncryption("lock")}
              >
                Lock
              </button>
            </div>
          )}
          {encryptionEnabled && !encryptionUnlocked && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void runEncryption("unlock")}
            >
              Unlock
            </button>
          )}
          <label className="field">
            <span>
              {encryptionEnabled && encryptionUnlocked ? "Current passphrase" : "Encryption passphrase"}
            </span>
            <input
              type="password"
              name="encryptionPassphrase"
              aria-label="Encryption passphrase"
              placeholder="At least 8 characters"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              value={passphrase}
              onChange={(e) => {
                setPassphrase(e.target.value);
                setError(null);
              }}
            />
          </label>
          {encryptionEnabled && encryptionUnlocked && (
            <label className="field">
              <span>New passphrase</span>
              <input
                type="password"
                name="newPassphrase"
                aria-label="New passphrase"
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
                value={newPassphrase}
                onChange={(e) => {
                  setNewPassphrase(e.target.value);
                  setError(null);
                }}
              />
            </label>
          )}
          {(!encryptionEnabled || !encryptionUnlocked) && (
            <>
              <label className="field">
                <span>Recovery key</span>
                <input
                  type="password"
                  name="recoveryKey"
                  aria-label="Recovery key"
                  placeholder="aur1:… from another device"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                  value={recovery}
                  onChange={(e) => {
                    setRecovery(e.target.value);
                    setError(null);
                  }}
                />
              </label>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void runEncryption("recovery")}
              >
                Use recovery key
              </button>
            </>
          )}
          {recoveryCode && (
            <p className="hint">
              Recovery key (copy it now): <code data-testid="recovery-code">{recoveryCode}</code>
            </p>
          )}
        </section>
        {(onCleanLocal || onCleanRemote || onDeleteRemote) && (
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
            {onDeleteRemote &&
              (confirmRemoteDelete ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runAccount("delete-remote")}
                >
                  Confirm delete open outline everywhere
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmRemoteDelete(true)}
                >
                  Delete open outline everywhere
                </button>
              ))}
          </div>
        )}
        {hiddenRemoteIds.length > 0 && (
          <section className="encryption-section" aria-label="Hidden synced outlines">
            <h3>Hidden synced outlines</h3>
            <p className="hint">
              These outlines were deleted locally. Restore a remote copy to add it back.
            </p>
            {hiddenRemoteIds.map((id) => (
              <button
                key={id}
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void runAccount("unhide", id)}
              >
                Restore {id}
              </button>
            ))}
          </section>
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
