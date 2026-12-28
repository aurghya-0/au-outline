import { mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { frameRecord } from "../../src/mcp/fsStorage";
import { OutlineStore } from "../../src/store/outlineStore";

export async function makeTempDataDir(prefix = "au-outline-mcp-test-"): Promise<string> {
  const dir = path.join(os.tmpdir(), `${prefix}${process.pid}-${Math.random().toString(36).slice(2)}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  return dir;
}

export async function writeIndexFile(
  dataDir: string,
  outlines: Array<{ id: string; title: string; updatedAt?: number }>,
  lastOpenedId: string | null = outlines[0]?.id ?? null,
): Promise<void> {
  await writeFile(
    path.join(dataDir, "index.json"),
    JSON.stringify({
      version: 1,
      outlines: outlines.map((o) => ({ id: o.id, title: o.title, updatedAt: o.updatedAt ?? 1_700_000_000_000 })),
      lastOpenedId,
    }),
  );
}

export async function writeOutlineFromStore(dataDir: string, id: string, store: OutlineStore): Promise<void> {
  const dir = path.join(dataDir, "outlines", id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "snap.loro"), store.save());
}

export interface UpdateStep {
  apply(store: OutlineStore): void;
}

/**
 * Write an outline with a snapshot baseline and then one framed incremental
 * update per step so FsOutlineStorage exercises log replay and compaction parity.
 */
export async function writeOutlineWithLogUpdates(
  dataDir: string,
  id: string,
  title: string,
  build: (store: OutlineStore) => void,
  steps: UpdateStep[],
  options: { snapshotAfterBuild?: boolean } = {},
): Promise<OutlineStore> {
  const store = OutlineStore.create(title);
  build(store);
  const dir = path.join(dataDir, "outlines", id);
  await mkdir(dir, { recursive: true });
  if (options.snapshotAfterBuild === false) {
    // Deliberately leave no snapshot; every step must be replayed from log.bin.
  } else {
    await writeFile(path.join(dir, "snap.loro"), store.save());
  }
  const frames: Uint8Array[] = [];
  for (const step of steps) {
    const before = store.versionVector();
    step.apply(store);
    const update = store.exportUpdate(before);
    if (update.length > 0) frames.push(frameRecord(update));
  }
  if (frames.length > 0) {
    const total = frames.reduce((sum, f) => sum + f.length, 0);
    const log = new Uint8Array(total);
    let pos = 0;
    for (const frame of frames) {
      log.set(frame, pos);
      pos += frame.length;
    }
    await writeFile(path.join(dir, "log.bin"), log);
  }
  return store;
}
