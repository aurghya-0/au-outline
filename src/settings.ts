import { invoke } from "./ipc";
import { newId } from "./model/id";

export interface AppSettings {
  version: 1;
  syncUrl: string;
  deviceId: string;
}

export async function loadSettings(): Promise<AppSettings> {
  const raw = await invoke<string | null>("settings_read");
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
    if (settings.deviceId !== data.deviceId) await saveSettings(settings);
    return settings;
  } catch {
    const fresh: AppSettings = { version: 1, syncUrl: "", deviceId: newId() };
    await saveSettings(fresh);
    return fresh;
  }
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await invoke("settings_write", { json: JSON.stringify(settings) });
}

export async function readSyncToken(): Promise<string | null> {
  return invoke<string | null>("sync_token_read");
}

export async function writeSyncToken(token: string): Promise<void> {
  await invoke("sync_token_write", { token });
}

export async function deleteSyncToken(): Promise<void> {
  await invoke("sync_token_delete");
}
