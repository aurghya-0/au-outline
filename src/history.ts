import { newId } from "./model/id";
import type { OutlineStorage } from "./persistence";
import { OutlineStore } from "./store/outlineStore";

export interface HistoryFrontier {
  peer: string;
  counter: number;
}

export interface HistoryCheckpoint {
  id: string;
  timestamp: number;
  label: string;
  frontiers: HistoryFrontier[];
}

export interface HistoryFile {
  version: 1;
  checkpoints: HistoryCheckpoint[];
}

export const MAX_HISTORY_CHECKPOINTS = 50;

export function emptyHistory(): HistoryFile {
  return { version: 1, checkpoints: [] };
}

function parseFrontiers(raw: unknown): HistoryFrontier[] | null {
  if (!Array.isArray(raw)) return null;
  const out: HistoryFrontier[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) return null;
    const obj = item as Record<string, unknown>;
    if (typeof obj.peer !== "string" || typeof obj.counter !== "number" || obj.counter < 0) {
      return null;
    }
    out.push({ peer: obj.peer, counter: Math.floor(obj.counter) });
  }
  return out;
}

export function parseHistory(raw: string | null): HistoryFile {
  if (!raw) return emptyHistory();
  try {
    const data = JSON.parse(raw) as Partial<HistoryFile>;
    if (data.version !== 1 || !Array.isArray(data.checkpoints)) return emptyHistory();
    const checkpoints: HistoryCheckpoint[] = [];
    for (const item of data.checkpoints) {
      if (typeof item !== "object" || item === null) continue;
      const obj = item as Partial<HistoryCheckpoint>;
      const frontiers = parseFrontiers(obj.frontiers);
      if (
        typeof obj.id !== "string" ||
        typeof obj.timestamp !== "number" ||
        typeof obj.label !== "string" ||
        !frontiers
      ) {
        continue;
      }
      checkpoints.push({ id: obj.id, timestamp: obj.timestamp, label: obj.label, frontiers });
    }
    return { version: 1, checkpoints };
  } catch {
    return emptyHistory();
  }
}

function sameFrontiers(a: readonly HistoryFrontier[], b: readonly HistoryFrontier[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.peer !== b[i]!.peer || a[i]!.counter !== b[i]!.counter) return false;
  }
  return true;
}

export async function readHistory(
  storage: OutlineStorage,
  outlineId: string,
): Promise<HistoryFile> {
  if (!storage.readHistory) return emptyHistory();
  return parseHistory(await storage.readHistory(outlineId));
}

export async function writeHistory(
  storage: OutlineStorage,
  outlineId: string,
  file: HistoryFile,
): Promise<void> {
  if (!storage.writeHistory) return;
  await storage.writeHistory(outlineId, JSON.stringify(file));
}

export function frontiersOfStore(store: OutlineStore): HistoryFrontier[] {
  return store.doc
    .oplogFrontiers()
    .map((f) => ({ peer: String(f.peer), counter: Number(f.counter) }));
}

/** Append a checkpoint for already-captured pre-mutation frontiers (capped). */
export async function recordHistoryFrontiers(
  storage: OutlineStorage,
  outlineId: string,
  frontiers: readonly HistoryFrontier[],
  label: string,
  now = Date.now(),
): Promise<HistoryCheckpoint | null> {
  if (!storage.readHistory || !storage.writeHistory) return null;
  const file = await readHistory(storage, outlineId);
  const last = file.checkpoints.at(-1);
  if (last && sameFrontiers(last.frontiers, frontiers)) return null;
  const checkpoint: HistoryCheckpoint = {
    id: newId(),
    timestamp: now,
    label,
    frontiers: frontiers.map((f) => ({ peer: f.peer, counter: f.counter })),
  };
  file.checkpoints.push(checkpoint);
  if (file.checkpoints.length > MAX_HISTORY_CHECKPOINTS) {
    file.checkpoints.splice(0, file.checkpoints.length - MAX_HISTORY_CHECKPOINTS);
  }
  await writeHistory(storage, outlineId, file);
  return checkpoint;
}

/** Append a checkpoint if frontiers are new; keeps the newest MAX_HISTORY_CHECKPOINTS. */
export async function recordHistoryCheckpoint(
  storage: OutlineStorage,
  outlineId: string,
  store: OutlineStore,
  label: string,
  now = Date.now(),
): Promise<HistoryCheckpoint | null> {
  return recordHistoryFrontiers(storage, outlineId, frontiersOfStore(store), label, now);
}

export interface PreviewRow {
  depth: number;
  text: string;
}

/** Read-only snapshot of the outline state at a set of Loro frontiers. */
export function previewAtFrontiers(
  store: OutlineStore,
  frontiers: readonly HistoryFrontier[],
  limit = 200,
): PreviewRow[] {
  const fork = store.doc.forkAt(
    frontiers.map((f) => ({ peer: f.peer as `${number}`, counter: f.counter })),
  );
  const snapshot = fork.export({ mode: "snapshot" });
  fork.free();
  const preview = OutlineStore.load(snapshot);
  try {
    return preview
      .rows()
      .slice(0, limit)
      .map((row) => ({ depth: row.depth, text: preview.getText(row.id) }));
  } finally {
    preview.close();
  }
}
