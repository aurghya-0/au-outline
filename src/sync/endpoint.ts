import { wrapEncryptedEndpoint } from "./crypto";
import type { SyncEndpoint } from "./transport";
import { createHttpEndpoint } from "./transport";

export interface SyncEndpointConfig {
  syncUrl: string;
  encryption?: unknown;
}

export function buildSyncEndpoint(
  settings: SyncEndpointConfig,
  token: string,
  key: Uint8Array | null,
): SyncEndpoint {
  const endpoint = createHttpEndpoint(settings.syncUrl, token);
  if (!settings.encryption) return endpoint;
  if (!key) throw new Error("sync encryption is locked — unlock it in Settings");
  return wrapEncryptedEndpoint(endpoint, key);
}
