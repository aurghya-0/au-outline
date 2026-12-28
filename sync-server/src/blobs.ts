import { createHash, randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

const SHA_RE = /^[0-9a-f]{64}$/;

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export class BlobStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  pathFor(sha256: string): string {
    if (!SHA_RE.test(sha256)) throw new Error("invalid blob hash");
    return join(this.root, sha256.slice(0, 2), sha256);
  }

  /** Store immutable bytes content-addressed by SHA-256; atomic temp -> fsync -> rename. */
  async put(bytes: Uint8Array): Promise<{ sha256: string; size: number }> {
    const sha256 = sha256Hex(bytes);
    const target = this.pathFor(sha256);
    await mkdir(dirname(target), { recursive: true });
    const tmp = `${target}.tmp-${randomBytes(8).toString("hex")}`;
    const handle = await open(tmp, "w");
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await rename(tmp, target);
    } catch (error) {
      await unlink(tmp).catch(() => {});
      // Another request writing the same content-addressed blob can win; both bytes match.
      const existing = await readFile(target).catch(() => null);
      if (!existing || !existing.equals(Buffer.from(bytes))) throw error;
    }
    return { sha256, size: bytes.length };
  }

  async get(sha256: string): Promise<Uint8Array> {
    return new Uint8Array(await readFile(this.pathFor(sha256)));
  }

  async remove(sha256: string): Promise<void> {
    await unlink(this.pathFor(sha256)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}
