import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  MCP_CLIENTS,
  generateOnlineClientConfig,
  onlineClientNote,
  parseClient,
} from "../mcp/clientConfig";
import type { McpClient } from "../mcp/clientConfig";
import {
  createMcpToken,
  createOAuthClient,
  listMcpTokens,
  listOAuthClients,
  onlineMcpUrl,
  revokeMcpToken,
  revokeOAuthClient,
} from "../mcp/onlineApi";
import type { McpTokenInfo, OAuthClientInfo } from "../mcp/onlineApi";
import type { OnlineMcpStatusInfo } from "../mcp/onlineHost";
import { isMobileApp } from "../ipc";
import { APP_FONTS, THEME_PALETTES } from "../settings";
import type { AppFont, Theme, ThemePalette } from "../settings";
import { isAdminUser } from "../sync/auth";
import type { AccountSession, AuthUser, ServerDevice } from "../sync/auth";
import { AdminPanel } from "./AdminPanel";
import { Icon } from "./Icon";

type SettingsSection = "account" | "admin" | "sync" | "appearance" | "encryption" | "mcp" | "maintenance";

const SECTIONS: Array<{ id: SettingsSection; label: string }> = [
  { id: "sync", label: "Sync" },
  { id: "appearance", label: "Appearance" },
  { id: "encryption", label: "Encryption" },
  { id: "mcp", label: "MCP server" },
  { id: "maintenance", label: "Maintenance" },
];

const MOBILE_SECTIONS = SECTIONS;

const WEB_SECTIONS: Array<{ id: SettingsSection; label: string }> = [
  { id: "account", label: "Account" },
  { id: "appearance", label: "Appearance" },
  { id: "encryption", label: "Encryption" },
  { id: "mcp", label: "MCP server" },
  { id: "maintenance", label: "Maintenance" },
];

const WEB_ADMIN_SECTIONS: Array<{ id: SettingsSection; label: string }> = [
  { id: "account", label: "Account" },
  { id: "admin", label: "Admin" },
  { id: "appearance", label: "Appearance" },
  { id: "encryption", label: "Encryption" },
  { id: "mcp", label: "MCP server" },
  { id: "maintenance", label: "Maintenance" },
];

interface SettingsProps {
  syncUrl: string;
  syncUsername?: string;
  syncDeviceName?: string;
  webMode: boolean;
  webUser: AuthUser | null;
  tokenPresent: boolean;
  devices: ServerDevice[];
  webSessions?: AccountSession[];
  onWebUpdateUsername: (username: string) => Promise<void>;
  onWebChangePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  onWebRevokeSession: (id: string) => Promise<void>;
  onWebDeleteAccount: (password: string) => Promise<void>;
  onLoadWebSessions: () => Promise<void>;
  onDesktopLogin: (
    url: string,
    username: string,
    password: string,
    deviceName: string,
  ) => Promise<void>;
  onDesktopLogout: (url: string) => Promise<void>;
  onWebLogout: (url: string) => Promise<void>;
  onCreateDevice: (url: string, name: string) => Promise<{ device: ServerDevice; token: string }>;
  onRevokeDevice: (url: string, id: string) => Promise<void>;
  encryptionEnabled: boolean;
  encryptionUnlocked: boolean;
  mcpAllowWrites: boolean;
  mcpStatus: OnlineMcpStatusInfo;
  mcpAuthToken: string;
  onSetMcpWrites: (enabled: boolean) => Promise<void>;
  onSave: (url: string, token: string) => Promise<void>;
  onSyncNow: (url: string, token: string) => Promise<void>;
  onCleanLocal?: () => Promise<string>;
  onCleanRemote?: () => Promise<string>;
  onDeleteRemote?: () => Promise<string>;
  onSetupEncryption: (passphrase: string) => Promise<string>;
  onUnlockEncryption: (passphrase: string) => Promise<void>;
  onUseRecoveryKey: (code: string, passphrase: string) => Promise<void>;
  onChangePassphrase: (oldPassphrase: string, newPassphrase: string) => Promise<void>;
  onLockEncryption: () => Promise<void>;
  theme: Theme;
  palette: ThemePalette;
  font: AppFont;
  onSetTheme: (theme: Theme) => void;
  onSetPalette: (palette: ThemePalette) => void;
  onSetFont: (font: AppFont) => void;
  onClose: () => void;
}

export function Settings({
  syncUrl,
  syncUsername,
  syncDeviceName,
  webMode,
  webUser,
  tokenPresent,
  devices,
  webSessions = [],
  onWebUpdateUsername,
  onWebChangePassword,
  onWebRevokeSession,
  onWebDeleteAccount,
  onLoadWebSessions,
  onDesktopLogin,
  onDesktopLogout,
  onWebLogout,
  onCreateDevice,
  onRevokeDevice,
  encryptionEnabled,
  encryptionUnlocked,
  mcpAllowWrites,
  mcpStatus,
  mcpAuthToken,
  onSetMcpWrites,
  onSave,
  onSyncNow,
  onCleanLocal,
  onCleanRemote,
  onDeleteRemote,
  onSetupEncryption,
  onUnlockEncryption,
  onUseRecoveryKey,
  onChangePassphrase,
  onLockEncryption,
  theme,
  palette,
  font,
  onSetTheme,
  onSetPalette,
  onSetFont,
  onClose,
}: SettingsProps) {
  const [section, setSection] = useState<SettingsSection>(() => (webMode ? "account" : "sync"));
  const [url, setUrl] = useState(syncUrl);
  const [accountUsername, setAccountUsername] = useState(webUser?.username ?? "");
  const [currentAccountPassword, setCurrentAccountPassword] = useState("");
  const [newAccountPassword, setNewAccountPassword] = useState("");
  const [confirmAccountPassword, setConfirmAccountPassword] = useState("");
  const [deleteAccountPassword, setDeleteAccountPassword] = useState("");
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const [token, setToken] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [createdDeviceToken, setCreatedDeviceToken] = useState<string | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const sections = webMode
    ? isAdminUser(webUser)
      ? WEB_ADMIN_SECTIONS
      : WEB_SECTIONS
    : isMobileApp
      ? MOBILE_SECTIONS
      : SECTIONS;
  const [newPassphrase, setNewPassphrase] = useState("");
  const [recovery, setRecovery] = useState("");
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [confirmRemoteDelete, setConfirmRemoteDelete] = useState(false);
  const [mcpClient, setMcpClient] = useState<McpClient>("claude");
  const [mcpCopied, setMcpCopied] = useState(false);
  const [mcpTokens, setMcpTokens] = useState<McpTokenInfo[]>([]);
  const [mcpTokenName, setMcpTokenName] = useState("");
  const [mcpTokenValue, setMcpTokenValue] = useState<string | null>(null);
  const [mcpTokensBusy, setMcpTokensBusy] = useState(false);
  const [oauthClients, setOauthClients] = useState<OAuthClientInfo[]>([]);
  const [oauthClientName, setOauthClientName] = useState("");
  const [oauthRedirectUris, setOauthRedirectUris] = useState("");
  const [oauthClientSecret, setOauthClientSecret] = useState<{ id: string; secret: string } | null>(null);
  const [writesBusy, setWritesBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // Only the web app is served by the sync server; a native shell's origin is not a server.
  const mcpBaseUrl = syncUrl || (webMode ? window.location.origin : "");
  let mcpEndpoint = "";
  try {
    mcpEndpoint = onlineMcpUrl(mcpBaseUrl);
  } catch {
    // A rejected URL (e.g. web served over plain http) must not crash the screen.
  }
  const mcpConfig = generateOnlineClientConfig(mcpClient, {
    url: mcpEndpoint || "https://your-sync-server/api/mcp",
    token: mcpTokenValue ?? "",
    oauthClientId: oauthClientSecret?.id ?? oauthClients[0]?.id,
    oauthClientSecret: oauthClientSecret?.secret,
  });
  const mcpText = [
    `Client: ${mcpConfig.label}`,
    `Endpoint: ${mcpEndpoint || "connect to sync first"}`,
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
    if (!webMode) return;
    void onLoadWebSessions().catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [onLoadWebSessions, webMode]);

  useEffect(() => {
    if (webUser) setAccountUsername(webUser.username);
  }, [webUser]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    if (isMobileApp) {
      // Don't pop the soft keyboard just from opening Settings on a phone.
      screenRef.current?.focus({ preventScroll: true });
    } else {
      const initial =
        urlRef.current ??
        screenRef.current?.querySelector<HTMLElement>(".settings-content input, .settings-content button");
      initial?.focus();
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

  const runAccount = async (action: "delete-remote") => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (action === "delete-remote") {
        const result = await onDeleteRemote?.();
        setConfirmRemoteDelete(false);
        setMessage(result ?? "Remote outline deleted");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const runAccountAction = async (
    action: "username" | "password" | "delete" | "revoke-session",
    id?: string,
  ) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (action === "username") {
        const nextName = accountUsername.trim();
        if (!nextName) throw new Error("enter a username");
        await onWebUpdateUsername(nextName);
        setMessage("Username updated");
      } else if (action === "password") {
        if (newAccountPassword.length < 10) throw new Error("new password must be at least 10 characters");
        if (newAccountPassword !== confirmAccountPassword) throw new Error("new passwords do not match");
        await onWebChangePassword(currentAccountPassword, newAccountPassword);
        setCurrentAccountPassword("");
        setNewAccountPassword("");
        setConfirmAccountPassword("");
        setCreatedDeviceToken(null);
        setMessage("Password changed; other browsers and desktop devices were signed out");
      } else if (action === "delete") {
        if (!deleteAccountPassword) throw new Error("enter your password to delete the account");
        await onWebDeleteAccount(deleteAccountPassword);
      } else if (action === "revoke-session" && id) {
        await onWebRevokeSession(id);
        setMessage("Session revoked");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const runDesktopLogin = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const loginName = username.trim();
      if (!loginName) throw new Error("enter a username");
      if (!password) throw new Error("enter your password");
      await onDesktopLogin(url.trim() || syncUrl, loginName, password, deviceName.trim());
      setPassword("");
      setMessage(`Signed in as ${loginName}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const runDesktopLogout = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await onDesktopLogout(url.trim() || syncUrl);
      setToken("");
      setMessage("Signed out — local only");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const runWebLogout = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await onWebLogout(url || window.location.origin);
      setCreatedDeviceToken(null);
      setMessage("Signed out");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const runCreateDevice = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const created = await onCreateDevice(url || window.location.origin, deviceName);
      setCreatedDeviceToken(created.token);
      setDeviceName("");
      setMessage(`Created device token for ${created.device.name}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const runRevokeDevice = async (id: string) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await onRevokeDevice(url || window.location.origin, id);
      setMessage("Device revoked");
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

  const refreshMcpTokens = async () => {
    if (!mcpBaseUrl) {
      setMcpTokens([]);
      setOauthClients([]);
      return;
    }
    try {
      setMcpTokens(await listMcpTokens(mcpBaseUrl, mcpAuthToken));
      setOauthClients(await listOAuthClients(mcpBaseUrl, mcpAuthToken));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const runCreateOAuthClient = async () => {
    if (!mcpBaseUrl) {
      setError("Connect to sync before creating an OAuth client");
      return;
    }
    setMcpTokensBusy(true);
    setError(null);
    setMessage(null);
    try {
      const redirectUris = oauthRedirectUris.split(/\s+/).filter(Boolean);
      const created = await createOAuthClient(mcpBaseUrl, mcpAuthToken, oauthClientName.trim(), redirectUris);
      setOauthClientSecret({ id: created.client.id, secret: created.secret });
      setOauthClientName("");
      setOauthRedirectUris("");
      await refreshMcpTokens();
      setMessage(`Created OAuth client "${created.client.name}" — copy the secret now`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setMcpTokensBusy(false);
    }
  };

  const runRevokeOAuthClient = async (id: string) => {
    setMcpTokensBusy(true);
    setError(null);
    setMessage(null);
    try {
      await revokeOAuthClient(mcpBaseUrl, mcpAuthToken, id);
      if (oauthClientSecret?.id === id) setOauthClientSecret(null);
      await refreshMcpTokens();
      setMessage("OAuth client revoked");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setMcpTokensBusy(false);
    }
  };

  useEffect(() => {
    if (section !== "mcp") return;
    void refreshMcpTokens();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, mcpBaseUrl, mcpAuthToken]);

  const runCreateMcpToken = async () => {
    if (!mcpBaseUrl) {
      setError("Connect to sync before creating an MCP token");
      return;
    }
    setMcpTokensBusy(true);
    setError(null);
    setMessage(null);
    try {
      const created = await createMcpToken(mcpBaseUrl, mcpAuthToken, mcpTokenName.trim());
      setMcpTokenValue(created.value);
      setMcpTokenName("");
      await refreshMcpTokens();
      setMessage(`Created online MCP token "${created.token.name}" — copy it now`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setMcpTokensBusy(false);
    }
  };

  const runRevokeMcpToken = async (id: string) => {
    setMcpTokensBusy(true);
    setError(null);
    setMessage(null);
    try {
      await revokeMcpToken(mcpBaseUrl, mcpAuthToken, id);
      await refreshMcpTokens();
      setMessage("MCP token revoked");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setMcpTokensBusy(false);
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
      className={`settings-screen${webMode ? " web-settings" : ""}`}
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
          {sections.map((item) => (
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
           {section === "admin" && webMode && webUser && isAdminUser(webUser) && (
             <AdminPanel
               baseUrl={syncUrl || (typeof window !== "undefined" ? window.location.origin : "")}
               currentUser={webUser}
             />
           )}

           {section === "account" && webMode && (
            <section className="settings-panel" aria-labelledby="settings-account-title">
              <h2 id="settings-account-title">Account</h2>
              <p className="hint">
                Signed in as <strong>{webUser?.username ?? ""}</strong>. Manage your username,
                password, active sessions, desktop devices and account data here.
              </p>

              <div className="settings-subsection">
                <h3>Username</h3>
                <form
                  className="settings-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void runAccountAction("username");
                  }}
                >
                  <label className="field">
                    <span>New username</span>
                    <input
                      type="text"
                      name="accountUsername"
                      aria-label="New username"
                      autoComplete="username"
                      autoCapitalize="none"
                      spellCheck={false}
                      disabled={busy}
                      value={accountUsername}
                      onChange={(event) => {
                        setAccountUsername(event.target.value);
                        setError(null);
                      }}
                    />
                  </label>
                  <div className="settings-form-actions">
                    <button type="submit" className="primary" disabled={busy}>
                      Save username
                    </button>
                  </div>
                </form>
              </div>

              <div className="settings-subsection">
                <h3>Password</h3>
                <p className="hint">
                  Changing your password signs out other browsers and all desktop apps.
                </p>
                <form
                  className="settings-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void runAccountAction("password");
                  }}
                >
                  <label className="field">
                    <span>Current password</span>
                    <input
                      type="password"
                      name="currentAccountPassword"
                      aria-label="Current password"
                      autoComplete="current-password"
                      disabled={busy}
                      value={currentAccountPassword}
                      onChange={(event) => {
                        setCurrentAccountPassword(event.target.value);
                        setError(null);
                      }}
                    />
                  </label>
                  <label className="field">
                    <span>New password</span>
                    <input
                      type="password"
                      name="newAccountPassword"
                      aria-label="New password"
                      autoComplete="new-password"
                      disabled={busy}
                      value={newAccountPassword}
                      onChange={(event) => {
                        setNewAccountPassword(event.target.value);
                        setError(null);
                      }}
                    />
                  </label>
                  <label className="field">
                    <span>Confirm new password</span>
                    <input
                      type="password"
                      name="confirmAccountPassword"
                      aria-label="Confirm new password"
                      autoComplete="new-password"
                      disabled={busy}
                      value={confirmAccountPassword}
                      onChange={(event) => {
                        setConfirmAccountPassword(event.target.value);
                        setError(null);
                      }}
                    />
                  </label>
                  <div className="settings-form-actions">
                    <button type="submit" className="primary" disabled={busy}>
                      Change password
                    </button>
                  </div>
                </form>
              </div>

              <div className="settings-subsection">
                <h3>Sessions</h3>
                <p className="hint">Browsers currently signed in to this account.</p>
                <div className="device-list" aria-label="Sessions">
                  {webSessions.length === 0 && <p className="hint">No active sessions.</p>}
                  {webSessions.map((session) => (
                    <div className="device-row" key={session.id}>
                      <span>
                        {session.current ? "This browser" : session.userAgent || "Unknown browser"}
                        {session.ip ? ` · ${session.ip}` : ""}
                        {" · "}
                        {new Date(session.createdAt).toLocaleDateString()}
                        {session.current ? " · current" : ""}
                      </span>
                      {!session.current && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy}
                          onClick={() => void runAccountAction("revoke-session", session.id)}
                        >
                          Revoke session
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="settings-subsection">
                <h3>Desktop devices</h3>
                <p className="hint">
                  Create a token for a client that uses a device token, or sign in directly from the
                  desktop app under Settings → Sync. Tokens are shown once and can be revoked
                  individually.
                </p>
                <form
                  className="settings-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void runCreateDevice();
                  }}
                >
                  <label className="field">
                    <span>Device name</span>
                    <input
                      type="text"
                      name="deviceName"
                      aria-label="Device name"
                      placeholder="Laptop"
                      value={deviceName}
                      autoComplete="off"
                      spellCheck={false}
                      disabled={busy}
                      onChange={(event) => {
                        setDeviceName(event.target.value);
                        setError(null);
                      }}
                    />
                  </label>
                  <button type="submit" className="secondary" disabled={busy}>
                    Create device token
                  </button>
                </form>
                {createdDeviceToken && (
                  <p className="hint">
                    Device token (copy it now):{" "}
                    <code data-testid="device-token">{createdDeviceToken}</code>
                  </p>
                )}
                <div className="device-list" aria-label="Devices">
                  {devices.length === 0 && <p className="hint">No devices yet.</p>}
                  {devices.map((device) => (
                    <div className="device-row" key={device.id}>
                      <span>
                        {device.name}
                        {device.revokedAt ? " (revoked)" : ""}
                      </span>
                      {!device.revokedAt && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy}
                          onClick={() => void runRevokeDevice(device.id)}
                        >
                          Revoke {device.name}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="settings-subsection">
                <h3>Sync & session</h3>
                <p className="hint">
                  Sync uses a secure <code>HttpOnly</code> browser session cookie; no sync token is
                  stored in page storage.
                </p>
                <div className="maintenance-row">
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void runWebLogout()}
                  >
                    Sign out
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void run("sync")}
                  >
                    Sync now
                  </button>
                </div>
              </div>

              <div className="settings-subsection web-danger">
                <h3>Delete account</h3>
                <p className="hint">
                  Permanently deletes this account, synced outlines, devices and local browser data.
                  This cannot be undone.
                </p>
                <label className="field">
                  <span>Confirm password</span>
                  <input
                    type="password"
                    name="deleteAccountPassword"
                    aria-label="Password to delete account"
                    autoComplete="current-password"
                    disabled={busy}
                    value={deleteAccountPassword}
                    onChange={(event) => {
                      setDeleteAccountPassword(event.target.value);
                      setError(null);
                    }}
                  />
                </label>
                {confirmDeleteAccount ? (
                  <div className="maintenance-row">
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => {
                        setConfirmDeleteAccount(false);
                        setDeleteAccountPassword("");
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="secondary danger"
                      disabled={busy}
                      onClick={() => void runAccountAction("delete")}
                    >
                      Delete account permanently
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => setConfirmDeleteAccount(true)}
                  >
                    Delete account…
                  </button>
                )}
              </div>
            </section>
          )}

          {section === "sync" && (
            <section className="settings-panel" aria-labelledby="settings-sync-title">
              <h2 id="settings-sync-title">Sync</h2>
              {webMode ? (
                webUser ? (
                  <>
                    <p className="hint">
                      Signed in as <strong>{webUser.username}</strong>. Sync uses a secure{" "}
                      <code>HttpOnly</code> browser session cookie; no sync token is stored in page
                      storage.
                    </p>
                    <div className="maintenance-row">
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => void runWebLogout()}
                      >
                        Sign out
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => void run("sync")}
                      >
                        Sync now
                      </button>
                    </div>
                    <div className="settings-subsection">
                      <h3>Devices</h3>
                      <p className="hint">
                        Create a token for a client that uses a device token, or paste it in the
                        desktop app under Settings → Sync → Use a device token instead. Tokens are
                        shown once and can be revoked individually.
                      </p>
                      <form
                        className="settings-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void runCreateDevice();
                        }}
                      >
                        <label className="field">
                          <span>Device name</span>
                          <input
                            type="text"
                            name="deviceName"
                            aria-label="Device name"
                            placeholder="Laptop"
                            value={deviceName}
                            autoComplete="off"
                            spellCheck={false}
                            disabled={busy}
                            onChange={(e) => {
                              setDeviceName(e.target.value);
                              setError(null);
                            }}
                          />
                        </label>
                        <button type="submit" className="secondary" disabled={busy}>
                          Create device token
                        </button>
                      </form>
                      {createdDeviceToken && (
                        <p className="hint">
                          Device token (copy it now):{" "}
                          <code data-testid="device-token">{createdDeviceToken}</code>
                        </p>
                      )}
                      <div className="device-list" aria-label="Devices">
                        {devices.length === 0 && <p className="hint">No devices yet.</p>}
                        {devices.map((device) => (
                          <div className="device-row" key={device.id}>
                            <span>
                              {device.name}
                              {device.revokedAt ? " (revoked)" : ""}
                            </span>
                            {!device.revokedAt && (
                              <button
                                type="button"
                                className="secondary"
                                disabled={busy}
                                onClick={() => void runRevokeDevice(device.id)}
                              >
                                Revoke {device.name}
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="hint">Sign in is required to use the web app.</p>
                )
              ) : tokenPresent ? (
                <>
                  <p className="hint">
                    Connected to <strong>{syncUrl || "sync server"}</strong>
                    {syncUsername ? (
                      <>
                        {" "}
                        as <strong>{syncUsername}</strong>
                      </>
                    ) : null}
                    {syncDeviceName ? <> · device: {syncDeviceName}</> : null}. The device token is
                    stored in the operating system keychain.
                  </p>
                  <div className="maintenance-row">
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void run("sync")}
                    >
                      Sync now
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void runDesktopLogout()}
                    >
                      Sign out
                    </button>
                  </div>
                  <p className="hint">
                    Signing out turns sync off and removes the token from this device. Local
                    outlines stay available.
                  </p>
                </>
              ) : (
                <>
                  <form
                    className="settings-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void runDesktopLogin();
                    }}
                  >
                    <label className="field">
                      <span>Server URL</span>
                      <input
                        ref={urlRef}
                        type="url"
                        name="syncUrl"
                        aria-label="Sync server URL"
                        placeholder="https://notes.example.com"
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
                      <span>Username</span>
                      <input
                        type="text"
                        name="username"
                        aria-label="Username"
                        autoComplete="username"
                        spellCheck={false}
                        disabled={busy}
                        value={username}
                        onChange={(e) => {
                          setUsername(e.target.value);
                          setError(null);
                        }}
                      />
                    </label>
                    <label className="field">
                      <span>Password</span>
                      <input
                        type="password"
                        name="password"
                        aria-label="Password"
                        autoComplete="current-password"
                        disabled={busy}
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          setError(null);
                        }}
                      />
                    </label>
                    <label className="field">
                      <span>Device name</span>
                      <input
                        type="text"
                        name="loginDeviceName"
                        aria-label="Login device name"
                        placeholder="Laptop"
                        autoComplete="off"
                        spellCheck={false}
                        disabled={busy}
                        value={deviceName}
                        onChange={(e) => {
                          setDeviceName(e.target.value);
                          setError(null);
                        }}
                      />
                    </label>
                    <p className="hint">
                      Use an https:// URL (http:// is allowed only for localhost). Signing in
                      creates a device token in the operating system keychain; the app stays usable
                      local-only without signing in.
                    </p>
                    <div className="settings-form-actions">
                      <button type="submit" className="primary" disabled={busy}>
                        Sign in
                      </button>
                    </div>
                  </form>
                  <details className="settings-advanced">
                    <summary>Use a device token instead</summary>
                    <form
                      className="settings-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void run("save");
                      }}
                    >
                      <label className="field">
                        <span>Device token</span>
                        <input
                          type="password"
                          name="token"
                          aria-label="Device token"
                          placeholder="Paste token from web Settings → Devices"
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
                        Paste a token created in web Settings → Devices and save it. It is stored in
                        the operating system keychain, never in settings files.
                      </p>
                      <div className="settings-form-actions">
                        <button type="submit" className="secondary" disabled={busy}>
                          Save token
                        </button>
                      </div>
                    </form>
                  </details>
                </>
              )}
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
              <div className="settings-subsection">
                <h3 id="settings-font-title">Writing font</h3>
                <div className="mode-options" role="group" aria-labelledby="settings-font-title">
                  {APP_FONTS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`mode-option${font === item.id ? " active" : ""}`}
                      aria-label={`${item.label} writing font`}
                      aria-pressed={font === item.id}
                      onClick={() => onSetFont(item.id)}
                    >
                      <span>{item.label}</span>
                    </button>
                  ))}
                </div>
              </div>
              <p className="hint">
                Each palette has light and dark variants; the topbar moon/sun button switches mode from
                anywhere. The writing font applies to outline rows and titles in desktop and web.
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
                The online MCP server is hosted by your sync server at{" "}
                <code>{mcpEndpoint || "<sync URL>/api/mcp"}</code> and relays agent requests to this
                app over an authenticated WebSocket, so coding agents can reach synced outlines
                from anywhere while this app is online. Local data and E2E keys stay in the app.
              </p>
              <p className="hint" data-testid="mcp-online-status">
                {!syncUrl && !webMode
                  ? "Connect to a sync server to enable online MCP."
                  : mcpStatus.connected
                    ? `Online · connected to ${mcpEndpoint}`
                    : mcpStatus.status === "connecting"
                      ? `Connecting to ${mcpEndpoint}…`
                      : `Offline${mcpStatus.error ? ` · ${mcpStatus.error}` : " · waiting for the app connection"}`}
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
                Allow MCP writes (mutating tools update this app's outlines)
              </label>
              <div className="settings-subsection">
                <h3>MCP tokens</h3>
                <p className="hint">
                  Agents authenticate to the online MCP endpoint with a token. Tokens are shown
                  once and can be revoked here.
                </p>
                <div className="maintenance-row">
                  <label className="field">
                    <span>Token name</span>
                    <input
                      type="text"
                      name="mcpTokenName"
                      aria-label="MCP token name"
                      placeholder="Claude Code"
                      value={mcpTokenName}
                      onChange={(e) => setMcpTokenName(e.target.value)}
                      disabled={mcpTokensBusy || !mcpBaseUrl}
                    />
                  </label>
                  <button
                    type="button"
                    className="secondary"
                    disabled={mcpTokensBusy || !mcpBaseUrl}
                    onClick={() => void runCreateMcpToken()}
                  >
                    Create MCP token
                  </button>
                </div>
                {mcpTokenValue && (
                  <p className="hint" data-testid="mcp-token-value">
                    MCP token (copy it now): <code>{mcpTokenValue}</code>
                  </p>
                )}
                {mcpTokens.filter((token) => token.revokedAt === null).length === 0 ? (
                  <p className="hint">No active MCP tokens yet.</p>
                ) : (
                  <ul className="mcp-token-list">
                    {mcpTokens
                      .filter((token) => token.revokedAt === null)
                      .map((token) => (
                        <li key={token.id}>
                          <span>
                            <strong>{token.name}</strong> · created{" "}
                            {new Date(token.createdAt).toLocaleDateString()}
                          </span>
                          <button
                            type="button"
                            className="secondary"
                            disabled={mcpTokensBusy}
                            onClick={() => void runRevokeMcpToken(token.id)}
                          >
                            Revoke
                          </button>
                        </li>
                      ))}
                  </ul>
                )}
              </div>
              <div className="settings-subsection">
                <h3>OAuth clients</h3>
                <p className="hint">
                  For clients that sign in with OAuth (Gemini and similar). Give the client
                  this id and secret; it opens a browser to sign in to this server. Clients that
                  support dynamic registration need no setup. Leave redirect URIs empty for local
                  apps such as Gemini CLI (http://localhost and http://127.0.0.1, any port). For
                  hosted apps such as the Gemini web app, paste the exact redirect URL they show.
                </p>
                <div className="maintenance-row">
                  <label className="field">
                    <span>Client name</span>
                    <input
                      type="text"
                      name="oauthClientName"
                      aria-label="OAuth client name"
                      placeholder="Gemini CLI"
                      value={oauthClientName}
                      onChange={(e) => setOauthClientName(e.target.value)}
                      disabled={mcpTokensBusy || !mcpBaseUrl}
                    />
                  </label>
                  <label className="field">
                    <span>Redirect URIs (optional)</span>
                    <input
                      type="text"
                      name="oauthRedirectUris"
                      aria-label="OAuth redirect URIs"
                      placeholder="https://…"
                      value={oauthRedirectUris}
                      onChange={(e) => setOauthRedirectUris(e.target.value)}
                      disabled={mcpTokensBusy || !mcpBaseUrl}
                    />
                  </label>
                  <button
                    type="button"
                    className="secondary"
                    disabled={mcpTokensBusy || !mcpBaseUrl}
                    onClick={() => void runCreateOAuthClient()}
                  >
                    Create OAuth client
                  </button>
                </div>
                {oauthClientSecret && (
                  <p className="hint" data-testid="oauth-client-secret">
                    Client id: <code>{oauthClientSecret.id}</code> · secret (copy it now):{" "}
                    <code>{oauthClientSecret.secret}</code>
                  </p>
                )}
                {oauthClients.length === 0 ? (
                  <p className="hint">No OAuth clients yet.</p>
                ) : (
                  <ul className="mcp-token-list">
                    {oauthClients.map((client) => (
                      <li key={client.id}>
                        <span>
                          <strong>{client.name}</strong> · <code>{client.id}</code>
                        </span>
                        <button
                          type="button"
                          className="secondary"
                          disabled={mcpTokensBusy}
                          onClick={() => void runRevokeOAuthClient(client.id)}
                        >
                          Revoke
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="settings-subsection">
                <h3>Agent client</h3>
                <label className="field">
                  <span>Client</span>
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
                        {generateOnlineClientConfig(client, { url: mcpEndpoint || "https://your-sync-server/api/mcp", token: "x" }).label}
                      </option>
                    ))}
                  </select>
                </label>
                <pre className="mcp-snippet" data-testid="mcp-snippet">{mcpText}</pre>
                <div className="maintenance-row">
                  <button type="button" className="secondary" onClick={() => void copyMcpConfig()}>
                    {mcpCopied ? "Copied" : "Copy MCP config"}
                  </button>
                </div>
                <p className="hint">{onlineClientNote(mcpClient)}</p>
              </div>
            </section>
          )}

          {section === "maintenance" && (
            <section className="settings-panel" aria-labelledby="settings-maintenance-title">
              <h2 id="settings-maintenance-title">Maintenance</h2>
              <p className="hint">
                Clean up deleted rows, compact remote sync history with a fresh snapshot, or delete
                the open outline everywhere.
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
                      Compact remote storage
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
