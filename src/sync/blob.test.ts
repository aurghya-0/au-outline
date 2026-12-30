import { describe, expect, it } from "vitest";
import { frameBlob, sha256Hex, unframeBlob, utf8Decode, utf8Encode } from "./blob";
import { createHttpSyncApi, normalizeSyncUrl } from "./transport";
import type { SyncHttpRequest, SyncHttpResponse } from "./transport";

describe("sync blob envelope", () => {
  it("frames with AUO1 magic and round-trips payloads", () => {
    const payload = utf8Encode("hello");
    const framed = frameBlob(payload);
    expect(Array.from(framed.subarray(0, 5))).toEqual([0x41, 0x55, 0x4f, 0x31, 0]);
    expect(utf8Decode(unframeBlob(framed))).toBe("hello");
    expect(unframeBlob(frameBlob(new Uint8Array(0))).length).toBe(0);
  });

  it("rejects bad magic, short blobs, unknown flags and reserved encryption flag", () => {
    expect(() => unframeBlob(new Uint8Array([1, 2, 3, 4, 0]))).toThrow(/header/);
    expect(() => unframeBlob(new Uint8Array([0x41, 0x55, 0x4f, 0x31]))).toThrow(/header/);
    expect(() => unframeBlob(frameBlob(new Uint8Array([1]), 0x01))).toThrow(/encrypted/);
    expect(() => unframeBlob(frameBlob(new Uint8Array([1]), 0x02))).toThrow(/flags/);
  });

  it("computes sha256 hex", async () => {
    expect(await sha256Hex(utf8Encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

function requestRecorder(responder: (req: SyncHttpRequest) => SyncHttpResponse | Promise<SyncHttpResponse>) {
  const requests: SyncHttpRequest[] = [];
  const http = async (req: SyncHttpRequest): Promise<SyncHttpResponse> => {
    requests.push(req);
    return responder(req);
  };
  return { requests, http };
}

describe("HTTP cursor sync API", () => {
  const ABC_SHA = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

  it("builds API URLs, encodes path/query values and sends raw bodies", async () => {
    const { requests, http } = requestRecorder(async (req) => {
      if (req.url.endsWith("/api/outlines")) {
        return {
          status: 200,
          body: utf8Encode(
            JSON.stringify({
              outlines: [
                {
                  id: "o/a",
                  role: "editor",
                  ownerId: "usr_1",
                  ownerName: "alice",
                  cursor: 2,
                  updatedAt: 10,
                  deletedAt: null,
                },
              ],
            }),
          ),
        };
      }
      if (req.method === "PUT" && req.url.includes("/updates/")) {
        return { status: 200, body: utf8Encode(JSON.stringify({ cursor: 1, sha256: ABC_SHA, size: 3 })) };
      }
      if (req.method === "PUT" && req.url.includes("/snapshot?")) {
        return { status: 200, body: utf8Encode(JSON.stringify({ cursor: 2, sha256: ABC_SHA, size: 3 })) };
      }
      if (req.url.includes("/changes?")) {
        return {
          status: 200,
          body: utf8Encode(
            JSON.stringify({
              cursor: 2,
              snapshot: null,
              updates: [{ cursor: 1, sha256: ABC_SHA, size: 3 }],
              nextCursor: 1,
            }),
          ),
        };
      }
      if (req.url.endsWith("/updates/1") || req.url.endsWith("/snapshot")) {
        return { status: 200, body: utf8Encode("abc") };
      }
      if (req.method === "DELETE") {
        return { status: 200, body: utf8Encode(JSON.stringify({ deleted: true, deletedAt: 9 })) };
      }
      if (req.url.includes("/wait?")) {
        return {
          status: 200,
          body: utf8Encode(JSON.stringify({ cursor: 0, deletedAt: null, changed: false })),
        };
      }
      return { status: 404 };
    });
    const api = createHttpSyncApi("https://sync.example.com/base///", "tok-1", http);

    expect(await api.listOutlines()).toEqual([
      {
        id: "o/a",
        role: "editor",
        ownerId: "usr_1",
        ownerName: "alice",
        cursor: 2,
        updatedAt: 10,
        deletedAt: null,
      },
    ]);
    expect(await api.putUpdate("o/a b", "dev 1", 2, utf8Encode("abc"))).toMatchObject({
      cursor: 1,
      sha256: ABC_SHA,
    });
    expect(await api.getChanges("o/a", 3, 10)).toMatchObject({ cursor: 2, nextCursor: 1 });
    expect(await api.getUpdate("o/a", 1, ABC_SHA)).toEqual(utf8Encode("abc"));
    expect(await api.getSnapshot("o/a", ABC_SHA)).toEqual(utf8Encode("abc"));
    expect(await api.putSnapshot("o/a", 2, utf8Encode("abc"))).toMatchObject({ cursor: 2 });
    expect(await api.deleteOutline("o/a")).toEqual({ deleted: true, deletedAt: 9 });
    expect(await api.waitForChanges!("o/a", 4, 12000)).toEqual({
      cursor: 0,
      deletedAt: null,
      changed: false,
    });

    expect(requests.map((r) => r.url)).toEqual([
      "https://sync.example.com/base/api/outlines",
      "https://sync.example.com/base/api/outlines/o%2Fa%20b/updates/dev%201/2",
      "https://sync.example.com/base/api/outlines/o%2Fa/changes?since=3&limit=10",
      "https://sync.example.com/base/api/outlines/o%2Fa/updates/1",
      "https://sync.example.com/base/api/outlines/o%2Fa/snapshot",
      "https://sync.example.com/base/api/outlines/o%2Fa/snapshot?coversCursor=2",
      "https://sync.example.com/base/api/outlines/o%2Fa",
      "https://sync.example.com/base/api/outlines/o%2Fa/wait?since=4&timeout=12000",
    ]);
    expect(requests.every((r) => r.token === "tok-1")).toBe(true);
    expect(requests[1]!.body).toEqual(utf8Encode("abc"));
    expect(requests[1]!.contentType).toBe("application/octet-stream");
  });

  it("returns null for missing blobs and throws with status/detail on failures", async () => {
    const missing = createHttpSyncApi("https://sync.example.com", "t", async (req) => {
      if (req.url.endsWith("/snapshot") || req.url.includes("/updates/1")) return { status: 404 };
      return { status: 200, body: utf8Encode("{}") };
    });
    expect(await missing.getUpdate("o", 1, ABC_SHA)).toBeNull();
    expect(await missing.getSnapshot("o", ABC_SHA)).toBeNull();

    const failing = createHttpSyncApi("https://sync.example.com", "t", async () => ({
      status: 401,
      body: utf8Encode(JSON.stringify({ error: "unauthorized" })),
    }));
    await expect(failing.listOutlines()).rejects.toThrow("list outlines failed (HTTP 401): unauthorized");
    await expect(failing.putUpdate("o", "d", 1, new Uint8Array([1]))).rejects.toThrow(/upload update failed/);
    await expect(failing.getChanges("o", 0)).rejects.toThrow(/fetch changes failed/);
  });

  it("verifies content hashes for downloaded updates and snapshots", async () => {
    const badHash = createHttpSyncApi("https://sync.example.com", "t", async () => ({
      status: 200,
      body: utf8Encode("tampered"),
    }));
    await expect(badHash.getUpdate("o", 1, ABC_SHA)).rejects.toThrow(/hash mismatch/);
    await expect(badHash.getSnapshot("o", ABC_SHA)).rejects.toThrow(/hash mismatch/);
  });

  it("downloads contiguous update ranges in one request and verifies sizes and hashes", async () => {
    const abc = utf8Encode("abc");
    const def = utf8Encode("def");
    const abcSha = await sha256Hex(abc);
    const defSha = await sha256Hex(def);
    const updates = [
      { cursor: 1, sha256: abcSha, size: abc.length },
      { cursor: 2, sha256: defSha, size: def.length },
    ];
    const combined = new Uint8Array([...abc, ...def]);
    const { requests, http } = requestRecorder(async (req) => {
      if (
        req.url.endsWith("/api/outlines/o%2Fa/updates?from=1&to=2") ||
        req.url.endsWith("/api/people/updates?from=1&to=2")
      ) {
        return { status: 200, body: combined };
      }
      return { status: 404 };
    });
    const api = createHttpSyncApi("https://sync.example.com/base", "tok", http);

    expect(await api.getUpdates!("o/a", updates)).toEqual([abc, def]);
    expect(await api.getPeopleUpdates!(updates)).toEqual([abc, def]);
    expect(requests.map((r) => r.url)).toEqual([
      "https://sync.example.com/base/api/outlines/o%2Fa/updates?from=1&to=2",
      "https://sync.example.com/base/api/people/updates?from=1&to=2",
    ]);

    const badSize = createHttpSyncApi("https://sync.example.com", "tok", async () => ({
      status: 200,
      body: abc,
    }));
    await expect(badSize.getUpdates!("o", updates)).rejects.toThrow(/size mismatch/);

    const badHash = createHttpSyncApi("https://sync.example.com", "tok", async () => ({
      status: 200,
      body: combined,
    }));
    await expect(
      badHash.getUpdates!("o", [
        { cursor: 1, sha256: defSha, size: abc.length },
        updates[1]!,
      ]),
    ).rejects.toThrow(/hash mismatch/);

    await expect(
      api.getUpdates!("o", [
        { cursor: 1, sha256: abcSha, size: abc.length },
        { cursor: 3, sha256: defSha, size: def.length },
      ]),
    ).rejects.toThrow(/contiguous/);
  });

  it("validates base URL and response shapes and allows cookie auth with an empty token", async () => {
    expect(() => createHttpSyncApi("  ", "t")).toThrow(/URL/);
    const cookieAuth = createHttpSyncApi("https://x", "");
    expect(cookieAuth).toBeTruthy();
    expect(normalizeSyncUrl("  ")).toBe("");
    expect(normalizeSyncUrl("https://sync.example.com/base///")).toBe(
      "https://sync.example.com/base",
    );
    expect(normalizeSyncUrl("http://localhost:8787/")).toBe("http://localhost:8787");
    expect(normalizeSyncUrl("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
    expect(() => normalizeSyncUrl("not a url")).toThrow(/invalid/);
    expect(() => normalizeSyncUrl("http://example.com")).toThrow(/https/);
    expect(() => normalizeSyncUrl("ftp://example.com")).toThrow(/https/);
    expect(() => normalizeSyncUrl("https://user:pass@example.com")).toThrow(/credentials/);
    expect(() => normalizeSyncUrl("https://example.com/?x=1")).toThrow(/query/);

    const bad = createHttpSyncApi("https://x", "t", async () => ({
      status: 200,
      body: utf8Encode(JSON.stringify({ outlines: "not-an-array" })),
    }));
    await expect(bad.listOutlines()).rejects.toThrow();
  });
});
