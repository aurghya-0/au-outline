import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  MCP_CLIENTS,
  clientNote,
  generateClientConfig as generateMcpConfig,
  parseClient,
} from "../mcp/clientConfig";
import type { McpClient } from "../mcp/clientConfig";
import { invoke, isTauri } from "../ipc";
import { THEME_PALETTES } from "../settings";
import type { Theme, ThemePalette } from "../settings";
import { Icon } from "./Icon";

interface BridgeStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  path: string;
  url: string;
  version: string;
}

type SettingsSection = "sync" | "appearance" | "encryption" | "mcp" | "maintenance";

const SECTIONS: Array<{ id: SettingsSection; label: string }> = [
  { id: "sync", label: "Sync" },
  { id: "appearance", label: "Appearance" },
  { id: "encryption", label: "Encryption" },
  { id: "mcp", label: "MCP server" },
  { id: "maintenance", label: "Maintenance" },
];

interface SettingsProps {
  syncUrl: string;
  tokenPresent: boolean;
  encryptionEnabled: boolean;
  encryptionUnlocked: boolean;
  hiddenRemoteIds?: string[];
  mcpAllowWrites: boolean;
  onSetMcpWrites: (enabled: boolean) => Promise<void>;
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
  theme: Theme;
  palette: ThemePalette;
  onSetTheme: (theme: Theme) => void;
  onSetPalette: (palette: ThemePalette) => void;
  onClose: () => void;
}

export function Settings({
  syncUrl,
  tokenPresent,
  encryptionEnabled,
  encryptionUnlocked,
  hiddenRemoteIds = [],
  mcpAllowWrites,
  onSetMcpWrites,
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
  theme,
  palette,
  onSetTheme,
  onSetPalette,
  onClose,
}: SettingsProps) {
  const [section, setSection] = useState<SettingsSection>("sync");
  const [url, setUrl] = useState(syncUrl);
  const [token, setToken] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [newPassphrase, setNewPassphrase] = useState("");
  const [recovery, setRecovery] = useState("");
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [confirmRemoteDelete, setConfirmRemoteDelete] = useState(false);
  const [mcpClient, setMcpClient] = useState<McpClient>("claude");
  const [mcpCopied, setMcpCopied] = useState(false);
  const [bridge, setBridge] = useState<BridgeStatus | null>(null);
  const [sidecarPath, setSidecarPath] = useState("au-outline-mcp");
  const [writesBusy, setWritesBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const mcpConfig = generateMcpConfig(mcpClient, { command: sidecarPath, args: [] });
  const mcpText = [
    `Client: ${mcpConfig.label}`,
    `Config: ${mcpConfig.configPath}`,
    "",
    "Setup command:",
    mcpConfig.setupCommand,
    "",
    "Config snippet:",
    mcpConfig.snippet,
  ].join("\n");
  const screenRef = useRef<HTMLDivElement | null>(null);
  const urlRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    urlRef.current?.focus();
    if (isTauri) {
      void invoke<BridgeStatus>("mcp_bridge_status").then(setBridge).catch(() => setBridge(null));
      void invoke<string>("mcp_sidecar_path").then(setSidecarPath).catch(() => {});
    }
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  const toggleWrites = async (enabled: boolean) => {
    setWritesBusy(true);
    setError(null);
    try {
      await onSetMcpWrites(enabled);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWritesBusy(false);
    }
  };

  const toggleBridge = async () => {
    if (!isTauri || !bridge) return;
    setWritesBusy(true);
    setError(null);
    try {
      const next = await invoke<BridgeStatus>("mcp_bridge_set_enabled", { enabled: !bridge.enabled });
      setBridge(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWritesBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const focusables = screenRef.current?.querySelectorAll<HTMLElement>(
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

  const copyMcpConfig = async () => {
    setError(null);
    try {
      await navigator.clipboard.writeText(mcpText);
      setMcpCopied(true);
    } catch {
      setError("Clipboard is unavailable — select the text above to copy it manually");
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

  const selectSection = (next: SettingsSection) => {
    setSection(next);
    setError(null);
    setMessage(null);
    setConfirmRemoteDelete(false);
  };

  return (
    <div
      ref={screenRef}
      className="settings-screen"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-title"
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <header className="settings-header">
        <button type="button" className="settings-back" onClick={onClose} disabled={busy}>
          Back
        </button>
        <h1 id="settings-title">Settings</h1>
      </header>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`settings-nav-item${section === item.id ? " active" : ""}`}
              aria-current={section === item.id ? "page" : undefined}
              onClick={() => selectSection(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <main className="settings-content">
          {section === "sync" && (
            <section className="settings-panel" aria-labelledby="settings-sync-title">
              <h2 id="settings-sync-title">Sync</h2>
              <form
                className="settings-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void run("save");
                }}
              >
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
                  Use an https:// URL (http:// is allowed only for localhost). The token goes into
                  the operating system keychain, never into settings files. Leave the URL empty to
                  turn sync off. {tokenPresent ? "A token is saved." : "No token saved yet."}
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
                <div className="settings-form-actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void run("sync")}
                  >
                    Sync now
                  </button>
                  <button type="submit" className="primary" disabled={busy}>
                    Save
                  </button>
                </div>
              </form>
            </section>
          )}

          {section === "appearance" && (
            <section className="settings-panel" aria-labelledby="settings-appearance-title">
              <h2 id="settings-appearance-title">Appearance</h2>
              <div className="settings-subsection">
                <h3 id="settings-mode-title">Color mode</h3>
                <div className="mode-options" role="group" aria-labelledby="settings-mode-title">
                  {(["light", "dark"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className={`mode-option${theme === mode ? " active" : ""}`}
                      aria-label={`${mode === "light" ? "Light" : "Dark"} mode`}
                      aria-pressed={theme === mode}
                      onClick={() => onSetTheme(mode)}
                    >
                      <Icon name={mode === "light" ? "sun" : "moon"} />
                      <span>{mode === "light" ? "Light" : "Dark"}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="settings-subsection">
                <h3 id="settings-palette-title">Palette</h3>
                <div className="palette-options" role="group" aria-labelledby="settings-palette-title">
                  {THEME_PALETTES.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`palette-option${palette === item.id ? " active" : ""}`}
                      aria-label={`${item.label} palette`}
                      aria-pressed={palette === item.id}
                      onClick={() => onSetPalette(item.id)}
                    >
                      <span className="palette-swatch" data-palette={item.id} aria-hidden="true" />
                      <span>{item.label}</span>
                    </button>
                  ))}
                </div>
              </div>
              <p className="hint">
                Each palette has light and dark variants; the topbar moon/sun button switches mode from
                anywhere.
              </p>
            </section>
          )}

          {section === "encryption" && (
            <section className="settings-panel" aria-labelledby="settings-encryption-title">
              <h2 id="settings-encryption-title">Encryption</h2>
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
          )}

          {section === "mcp" && (
            <section className="settings-panel" aria-labelledby="settings-mcp-title">
              <h2 id="settings-mcp-title">MCP server</h2>
              <p className="hint">
                Coding agents can read all local outlines over stdio with{" "}
                <code>au-outline-mcp</code> (tools: list_outlines, get_outline, get_node,
                search_outlines, export_outline; resources: outline://…). Writes are opt-in and
                off by default; the sidecar never sees sync tokens or keychain entries.
              </p>
              <label className="inline-check">
                <input
                  type="checkbox"
                  name="mcpAllowWrites"
                  aria-label="Allow MCP writes"
                  checked={mcpAllowWrites}
                  disabled={writesBusy}
                  onChange={(e) => void toggleWrites(e.target.checked)}
                />
                Allow MCP writes (mutating tools + live app bridge)
              </label>
              {isTauri && bridge && (
                <div className="mcp-bridge">
                  <p className="hint" data-testid="mcp-bridge-status">
                    Bridge: {bridge.enabled ? "running" : "stopped"} · 127.0.0.1:{bridge.port} ·{" "}
                    <code>{bridge.path}</code>
                  </p>
                  <div className="maintenance-row">
                    <button
                      type="button"
                      className="secondary"
                      disabled={writesBusy}
                      onClick={() => void toggleBridge()}
                    >
                      {bridge.enabled ? "Stop MCP bridge" : "Start MCP bridge"}
                    </button>
                  </div>
                </div>
              )}
              {!isTauri && (
                <p className="hint" data-testid="mcp-bridge-status">
                  App bridge is available in the desktop app; this browser view can read/write local
                  storage only.
                </p>
              )}
              <label className="field">
                <span>Agent client</span>
                <select
                  name="mcpClient"
                  aria-label="MCP client"
                  value={mcpClient}
                  onChange={(e) => {
                    setMcpClient(parseClient(e.target.value));
                    setMcpCopied(false);
                  }}
                >
                  {MCP_CLIENTS.map((client) => (
                    <option key={client} value={client}>
                      {generateMcpConfig(client, { command: sidecarPath, args: [] }).label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="hint" data-testid="mcp-sidecar-path">
                Sidecar path: <code>{sidecarPath}</code>
              </p>
              <pre className="mcp-snippet" data-testid="mcp-snippet">{mcpText}</pre>
              <div className="maintenance-row">
                <button type="button" className="secondary" onClick={() => void copyMcpConfig()}>
                  {mcpCopied ? "Copied" : "Copy MCP config"}
                </button>
              </div>
              <p className="hint">{clientNote(mcpClient)}</p>
            </section>
          )}

          {section === "maintenance" && (
            <section className="settings-panel" aria-labelledby="settings-maintenance-title">
              <h2 id="settings-maintenance-title">Maintenance</h2>
              <p className="hint">
                Clean up deleted rows and remote snapshots, restore locally hidden synced outlines,
                or delete the open outline everywhere.
              </p>
              {(onCleanLocal || onCleanRemote || onDeleteRemote) && (
                <div className="maintenance-row">
                  {onCleanLocal && (
                    <button type="button" disabled={busy} onClick={() => void runCleanup("local")}>
                      Clean deleted rows locally
                    </button>
                  )}
                  {onCleanRemote && (
                    <button type="button" disabled={busy} onClick={() => void runCleanup("remote")}>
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
              <section className="settings-subsection" aria-label="Hidden synced outlines">
                <h3>Hidden synced outlines</h3>
                <p className="hint">
                  Outlines deleted locally stay hidden from remote discovery. Restore a remote copy
                  to add it back.
                </p>
                {hiddenRemoteIds.length === 0 ? (
                  <p className="hint">No hidden synced outlines.</p>
                ) : (
                  hiddenRemoteIds.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void runAccount("unhide", id)}
                    >
                      Restore {id}
                    </button>
                  ))
                )}
              </section>
            </section>
          )}

          {message && (
            <p className="settings-message" role="status">
              {message}
            </p>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </main>
      </div>
    </div>
  );
}
