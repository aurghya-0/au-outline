import type { R2BucketLike, R2ObjectLike } from "./index";

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

interface Stored {
  bytes: Uint8Array;
  etag: string;
}

/** Minimal in-memory R2 stand-in for tests and the local smoke server. */
export class FakeR2Bucket implements R2BucketLike {
  readonly objects = new Map<string, Stored>();
  readonly pageSize: number;
  constructor(pageSize = 1000) {
    this.pageSize = pageSize;
  }

  async get(key: string): Promise<R2ObjectLike | null> {
    const obj = this.objects.get(key);
    if (!obj) return null;
    const copy = obj.bytes.slice();
    return {
      key,
      size: copy.length,
      etag: obj.etag,
      async arrayBuffer(): Promise<ArrayBuffer> {
        return copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength) as ArrayBuffer;
      },
    };
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async put(key: string, value: Uint8Array): Promise<{ etag: string }> {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", value as BufferSource));
    const etag = toHex(digest.subarray(0, 16));
    this.objects.set(key, { bytes: value.slice(), etag });
    return { etag };
  }

  async list(options: { prefix: string; cursor?: string; limit?: number }): Promise<{
    objects: Array<{ key: string; size: number; etag: string }>;
    truncated: boolean;
    cursor?: string;
  }> {
    const matching = [...this.objects.entries()]
      .filter(([key]) => key.startsWith(options.prefix))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const start = options.cursor ? Number(options.cursor) : 0;
    const limit = options.limit ?? this.pageSize;
    const page = matching.slice(start, start + limit);
    const truncated = start + page.length < matching.length;
    return {
      objects: page.map(([key, obj]) => ({ key, size: obj.bytes.length, etag: obj.etag })),
      truncated,
      cursor: truncated ? String(start + page.length) : undefined,
    };
  }
}
