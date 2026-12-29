import type { OpenOutlineData, OutlineStorage } from "../persistence";
import type { McpReadStorage } from "./service";

/**
 * Adapts the app's local storage (Tauri IPC or browser IndexedDB) to the read
 * service used by the in-app online MCP host. The monotonic generation is
 * bumped before each request so stale cached stores/search docs are dropped.
 */
export class AppMcpStorage implements McpReadStorage {
  readonly #storage: OutlineStorage;
  readonly #hasSync: () => boolean;
  #generation = 0;

  constructor(storage: OutlineStorage, hasSync: () => boolean) {
    this.#storage = storage;
    this.#hasSync = hasSync;
  }

  bump(): void {
    this.#generation++;
  }

  async signature(id: string): Promise<string> {
    return `${this.#generation}:${id}`;
  }

  async hasSyncState(): Promise<boolean> {
    return this.#hasSync();
  }

  open(id: string): Promise<OpenOutlineData> {
    return this.#storage.open(id);
  }

  append(id: string, record: Uint8Array): Promise<void> {
    return this.#storage.append(id, record);
  }

  compact(id: string, snapshot: Uint8Array): Promise<void> {
    return this.#storage.compact(id, snapshot);
  }

  remove(id: string): Promise<void> {
    return this.#storage.remove(id);
  }

  trashOutline(id: string): Promise<string> {
    if (this.#storage.trashOutline) return this.#storage.trashOutline(id);
    return this.#storage.remove(id).then(() => `trash/${id}`);
  }

  readIndex(): Promise<string | null> {
    return this.#storage.readIndex();
  }

  writeIndex(json: string): Promise<void> {
    return this.#storage.writeIndex(json);
  }

  readHistory(id: string): Promise<string | null> {
    return this.#storage.readHistory ? this.#storage.readHistory(id) : Promise.resolve(null);
  }

  writeHistory(id: string, json: string): Promise<void> {
    return this.#storage.writeHistory ? this.#storage.writeHistory(id, json) : Promise.resolve();
  }
}
