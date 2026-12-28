import { wrapEncryptedApi } from "./crypto";
import type { SyncApi } from "./transport";
import { createHttpSyncApi } from "./transport";

export interface SyncEndpointConfig {
  syncUrl: string;
  encryption?: unknown;
}

export function buildSyncApi(
  settings: SyncEndpointConfig,
  token: string,
  key: Uint8Array | null,
): SyncApi {
  const api = createHttpSyncApi(settings.syncUrl, token);
  if (!settings.encryption) return api;
  if (!key) throw new Error("sync encryption is locked — unlock it in Settings");
  return wrapEncryptedApi(api, key);
}
