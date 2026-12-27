import { invoke } from "../ipc";
import type { SyncStateStore } from "./engine";

export class IpcSyncStateStore implements SyncStateStore {
  readonly outlineId: string;

  constructor(outlineId: string) {
    this.outlineId = outlineId;
  }

  read(): Promise<string | null> {
    return invoke<string | null>("outline_sync_read", { id: this.outlineId });
  }

  write(json: string): Promise<void> {
    return invoke("outline_sync_write", { id: this.outlineId, json });
  }
}
