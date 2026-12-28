import { invoke, isTauri } from "../ipc";
import { webStorage } from "../webStorage";
import type { SyncStateStore } from "./engine";

export class IpcSyncStateStore implements SyncStateStore {
  readonly outlineId: string;

  constructor(outlineId: string) {
    this.outlineId = outlineId;
  }

  read(): Promise<string | null> {
    if (!isTauri) return webStorage.readSyncState(this.outlineId);
    return invoke<string | null>("outline_sync_read", { id: this.outlineId });
  }

  write(json: string): Promise<void> {
    if (!isTauri) return webStorage.writeSyncState(this.outlineId, json);
    return invoke("outline_sync_write", { id: this.outlineId, json });
  }
}
