import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  crc32,
  defaultDataDir,
  frameRecord,
  FsOutlineStorage,
  isValidOutlineId,
  parseLogFrames,
} from "./fsStorage";
import { ToolError } from "./errors";
import { openStore } from "../persistence";

const cleanup: string[] = [];

afterEach(async () => {
  while (cleanup.length > 0) {
    const dir = cleanup.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  cleanup.push(dir);
  return dir;
}

describe("CRC-framed log parsing (Rust parity)", () => {
  it("computes the standard CRC32 test vector", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("reads the shared fixture bytes and ignores trailing garbage", async () => {
    const bytes = new Uint8Array(await readFile("tests/fixtures/mcp-storage/log.bin"));
    const parsed = parseLogFrames(bytes);
    expect(parsed.records.map((r) => [...r])).toEqual([
      [...new TextEncoder().encode("hello")],
      [0, 1, 2, 255],
    ]);
    expect(parsed.tailBytes).toBe(3);
  });

  it("stops at a torn tail or bad CRC but keeps earlier records", () => {
    const a = frameRecord(new TextEncoder().encode("first"));
    const b = frameRecord(new TextEncoder().encode("second"));
    const torn = new Uint8Array([...a, ...b.subarray(0, b.length - 2)]);
    expect(parseLogFrames(torn).records.map((r) => new TextDecoder().decode(r))).toEqual(["first"]);
    const corrupt = new Uint8Array([...a, ...b]);
    corrupt[corrupt.length - 2] ^= 0xff;
    expect(parseLogFrames(corrupt).records.map((r) => new TextDecoder().decode(r))).toEqual(["first"]);
    const garbage = new Uint8Array([...a, 0xff, 0, 1]);
    const parsed = parseLogFrames(garbage);
    expect(parsed.records).toHaveLength(1);
    expect(parsed.tailBytes).toBe(3);
  });

  it("rejects empty and oversized frames", () => {
    expect(() => frameRecord(new Uint8Array())).toThrow(ToolError);
    expect(() => frameRecord(new Uint8Array(64 * 1024 * 1024 + 1))).toThrow(ToolError);
  });
});

describe("FsOutlineStorage", () => {
  it("reads the shared snapshot/log fixture with the desktop store", async () => {
    const storage = new FsOutlineStorage("tests/fixtures/mcp-storage");
    const store = await openStore("fix-1", storage);
    expect(store.title()).toBe("Fixture Outline");
    expect(store.rows().map((row) => store.getText(row.id))).toEqual(["Alpha", "Beta"]);
    store.close();
  });

  it("rejects invalid ids before touching the filesystem", async () => {
    const storage = new FsOutlineStorage("tests/fixtures/mcp-storage");
    for (const bad of ["", "../escape", "a/b", "a\\b", "x".repeat(65), "has space", "dot.name"]) {
      expect(isValidOutlineId(bad)).toBe(false);
      await expect(storage.open(bad)).rejects.toMatchObject({ code: "invalid_outline_id" });
    }
    expect(isValidOutlineId("019a-bc_12")).toBe(true);
  });

  it("returns missing for an absent data directory and ignores external files", async () => {
    const dir = await tempDir("au-mcp-empty-");
    const storage = new FsOutlineStorage(path.join(dir, "does-not-exist"));
    expect(await storage.readIndex()).toBeNull();
    await expect(storage.open("outline")).rejects.toMatchObject({ code: "outline_not_found" });
  });

  it("rejects symlinked outline directories and log files when symlinks are available", async () => {
    const dir = await tempDir("au-mcp-symlink-");
    const outside = await tempDir("au-mcp-outside-");
    await mkdir(path.join(dir, "outlines"), { recursive: true });
    await mkdir(path.join(outside, "secret"), { recursive: true });
    await writeFile(path.join(outside, "secret", "snap.loro"), "outside");
    const storage = new FsOutlineStorage(dir);
    try {
      await symlink(path.join(outside, "secret"), path.join(dir, "outlines", "escape"), "junction");
    } catch {
      return; // Windows without junction/symlink permission.
    }
    await expect(storage.open("escape")).rejects.toMatchObject({ code: "storage_error" });
    await expect(storage.signature("escape")).rejects.toMatchObject({ code: "storage_error" });
  });

  it("rejects symlinked snapshot files when symlinks are available", async () => {
    const dir = await tempDir("au-mcp-filelink-");
    const outside = await tempDir("au-mcp-outside-file-");
    await mkdir(path.join(dir, "outlines", "outline"), { recursive: true });
    await writeFile(path.join(outside, "snap.loro"), "outside");
    try {
      await symlink(path.join(outside, "snap.loro"), path.join(dir, "outlines", "outline", "snap.loro"), "file");
    } catch {
      return;
    }
    const storage = new FsOutlineStorage(dir);
    await expect(storage.open("outline")).rejects.toMatchObject({ code: "storage_error" });
  });

  it("implements all write methods as read-only errors", async () => {
    const storage = new FsOutlineStorage("tests/fixtures/mcp-storage");
    for (const call of [
      () => storage.append("fix-1", new Uint8Array([1])),
      () => storage.compact("fix-1", new Uint8Array([1])),
      () => storage.remove("fix-1"),
      () => storage.writeIndex("{}"),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: "read_only" });
    }
  });

  it("checks local-only via sync.json existence without reading it", async () => {
    const dir = await tempDir("au-mcp-sync-");
    const outlineDir = path.join(dir, "outlines", "o1");
    await mkdir(outlineDir, { recursive: true });
    const storage = new FsOutlineStorage(dir);
    expect(await storage.hasSyncState("o1")).toBe(false);
    await writeFile(path.join(outlineDir, "sync.json"), "not json");
    expect(await storage.hasSyncState("o1")).toBe(true);
  });

  it("resolves the platform default data dir and env override", () => {
    const old = process.env.AU_OUTLINE_DATA_DIR;
    process.env.AU_OUTLINE_DATA_DIR = path.join(os.tmpdir(), "au-override");
    try {
      expect(defaultDataDir()).toBe(path.join(os.tmpdir(), "au-override"));
    } finally {
      if (old === undefined) delete process.env.AU_OUTLINE_DATA_DIR;
      else process.env.AU_OUTLINE_DATA_DIR = old;
    }
    expect(path.basename(defaultDataDir())).toBe("com.auoutline.app");
  });
});
