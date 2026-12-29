import { invoke, isTauri } from "./ipc";
import { newId } from "./model/id";
import { webStorage } from "./webStorage";
import type { SyncEncryptionMeta } from "./sync/crypto";

export type Theme = "light" | "dark";
export type ThemePalette = "blue" | "grey" | "red" | "purple";
export type AppFont = "serif" | "sans" | "mono";

export const APP_FONTS: ReadonlyArray<{ id: AppFont; label: string }> = [
  { id: "serif", label: "Serif" },
  { id: "sans", label: "Sans" },
  { id: "mono", label: "Monospace" },
];

export function parseAppFont(value: unknown): AppFont | undefined {
  return value === "serif" || value === "sans" || value === "mono" ? value : undefined;
}

export const THEME_PALETTES: ReadonlyArray<{ id: ThemePalette; label: string }> = [
  { id: "blue", label: "Blue" },
  { id: "grey", label: "Grey" },
  { id: "red", label: "Red" },
  { id: "purple", label: "Purple" },
];

export function parseThemePalette(value: unknown): ThemePalette | undefined {
  return value === "blue" || value === "grey" || value === "red" || value === "purple"
    ? value
    : undefined;
}

export interface AppSettings {
  version: 1;
  syncUrl: string;
  deviceId: string;
  /** Optional E2E encryption metadata; the master key itself lives in the OS keychain. */
  encryption?: SyncEncryptionMeta;
  /** Opt-in for MCP write tools/bridge mutations (off by default). */
  mcpAllowWrites?: boolean;
  /** Explicit UI theme; absent follows the OS color scheme. */
  theme?: Theme;
  /** Color palette family; absent defaults to red. */
  palette?: ThemePalette;
  /** Writing surface family; absent defaults to serif. */
  font?: AppFont;
  /** Desktop account display name from last device login; token stays in keychain. */
  syncUsername?: string;
  /** Desktop account id from last device login; scopes local people data. */
  syncUserId?: string;
  /** Desktop device name from last device login. */
  syncDeviceName?: string;
}

export function parseEncryptionMeta(value: unknown): SyncEncryptionMeta | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1) return undefined;
  const kdf = raw.kdf as Record<string, unknown> | undefined;
  if (
    typeof raw.saltB64 !== "string" ||
    typeof raw.nonceB64 !== "string" ||
    typeof raw.wrappedKeyB64 !== "string" ||
    !kdf ||
    kdf.algorithm !== "argon2id" ||
    typeof kdf.m !== "number" ||
    typeof kdf.t !== "number" ||
    typeof kdf.p !== "number"
  ) {
    return undefined;
  }
  return {
    version: 1,
    saltB64: raw.saltB64,
    nonceB64: raw.nonceB64,
    wrappedKeyB64: raw.wrappedKeyB64,
    kdf: { algorithm: "argon2id", m: kdf.m, t: kdf.t, p: kdf.p },
  };
}

export async function loadSettings(): Promise<AppSettings> {
  const raw = isTauri
    ? await invoke<string | null>("settings_read")
    : await webStorage.readSettings();
  if (raw === null) {
    const fresh: AppSettings = { version: 1, syncUrl: "", deviceId: newId() };
    await saveSettings(fresh);
    return fresh;
  }
  try {
    const data = JSON.parse(raw) as Partial<AppSettings>;
    const deviceId =
      typeof data.deviceId === "string" && data.deviceId.length > 0 ? data.deviceId : newId();
    const settings: AppSettings = {
      version: 1,
      syncUrl: typeof data.syncUrl === "string" ? data.syncUrl : "",
      deviceId,
    };
    const encryption = parseEncryptionMeta(data.encryption);
    if (encryption) settings.encryption = encryption;
    if (data.mcpAllowWrites === true) settings.mcpAllowWrites = true;
    if (data.theme === "light" || data.theme === "dark") settings.theme = data.theme;
    const palette = parseThemePalette(data.palette);
    if (palette) settings.palette = palette;
    const font = parseAppFont(data.font);
    if (font) settings.font = font;
    if (typeof data.syncUsername === "string" && data.syncUsername.length > 0) {
      settings.syncUsername = data.syncUsername;
    }
    if (typeof data.syncUserId === "string" && data.syncUserId.length > 0) {
      settings.syncUserId = data.syncUserId;
    }
    if (typeof data.syncDeviceName === "string" && data.syncDeviceName.length > 0) {
      settings.syncDeviceName = data.syncDeviceName;
    }
    if (settings.deviceId !== data.deviceId) await saveSettings(settings);
    return settings;
  } catch {
    const fresh: AppSettings = { version: 1, syncUrl: "", deviceId: newId() };
    await saveSettings(fresh);
    return fresh;
  }
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  if (isTauri) await invoke("settings_write", { json: JSON.stringify(settings) });
  else await webStorage.writeSettings(JSON.stringify(settings));
}

export async function readSyncToken(): Promise<string | null> {
  if (!isTauri) return null;
  return invoke<string | null>("sync_token_read");
}

export async function writeSyncToken(token: string): Promise<void> {
  if (!isTauri) return;
  await invoke("sync_token_write", { token });
}

export async function deleteSyncToken(): Promise<void> {
  if (!isTauri) return;
  await invoke("sync_token_delete");
}

export async function readE2eKey(): Promise<string | null> {
  if (!isTauri) return null;
  return invoke<string | null>("sync_e2e_key_read");
}

export async function writeE2eKey(key: string): Promise<void> {
  if (!isTauri) return;
  await invoke("sync_e2e_key_write", { key });
}

export async function deleteE2eKey(): Promise<void> {
  if (!isTauri) return;
  await invoke("sync_e2e_key_delete");
}
