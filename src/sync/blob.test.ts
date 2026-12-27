import { describe, expect, it } from "vitest";
import { frameBlob, sha256Hex, unframeBlob, utf8Decode, utf8Encode } from "./blob";
import { createHttpEndpoint, normalizeSyncUrl } from "./transport";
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

function requestRecorder(responder: (req: SyncHttpRequest) => SyncHttpResponse) {
  const requests: SyncHttpRequest[] = [];
  const http = async (req: SyncHttpRequest): Promise<SyncHttpResponse> => {
    requests.push(req);
    return responder(req);
  };
  return { requests, http };
}

describe("HTTP sync endpoint", () => {
  it("builds Worker URLs, encodes keys and sends auth/conditional headers", async () => {
    const { requests, http } = requestRecorder((req) => {
      if (req.url.includes("/v1/list")) {
        return {
          status: 200,
          body: utf8Encode(JSON.stringify([{ key: "o/x/dev/d/1.bin", size: 3, etag: "e1" }])),
        };
      }
      if (req.method === "PUT") return { status: 200, body: utf8Encode(JSON.stringify({ etag: "e2" })) };
      if (req.ifNoneMatch) return { status: 304, etag: req.ifNoneMatch };
      return { status: 200, body: utf8Encode("abc"), etag: "e3" };
    });
    const endpoint = createHttpEndpoint("https://sync.example.com/base///", "tok-1", http);

    expect(await endpoint.list("o/a b/")).toEqual([{ key: "o/x/dev/d/1.bin", size: 3, etag: "e1" }]);
    expect(await endpoint.put("o/x/dev/d/1.bin", utf8Encode("abc"))).toEqual({ etag: "e2" });
    expect(await endpoint.get("o/x/dev/d/1.bin")).toEqual({
      status: 200,
      body: utf8Encode("abc"),
      etag: "e3",
    });
    expect(await endpoint.get("o/x/dev/d/1.bin", "e3")).toEqual({
      status: 304,
      etag: "e3",
      body: undefined,
    });
    expect(requests.map((r) => r.url)).toEqual([
      "https://sync.example.com/base/v1/list?prefix=o%2Fa%20b%2F",
      "https://sync.example.com/base/v1/obj/o/x/dev/d/1.bin",
      "https://sync.example.com/base/v1/obj/o/x/dev/d/1.bin",
      "https://sync.example.com/base/v1/obj/o/x/dev/d/1.bin",
    ]);
    expect(requests.every((r) => r.token === "tok-1")).toBe(true);
    expect(requests[3]!.ifNoneMatch).toBe("e3");
    expect(requests[1]!.body).toEqual(utf8Encode("abc"));
  });

  it("returns 404 as a result and throws with server detail on other failures", async () => {
    const notFound = createHttpEndpoint("https://sync.example.com", "t", async () => ({ status: 404 }));
    expect(await notFound.get("k/a")).toEqual({ status: 404, etag: null });

    const failing = createHttpEndpoint("https://sync.example.com", "t", async () => ({
      status: 401,
      body: utf8Encode(JSON.stringify({ error: "unauthorized" })),
    }));
    await expect(failing.list("")).rejects.toThrow("list failed (HTTP 401): unauthorized");
    await expect(failing.put("k/a", new Uint8Array([1]))).rejects.toThrow(/put failed/);
    await expect(failing.get("k/a")).rejects.toThrow(/get failed/);
  });

  it("validates base URL and token and rejects malformed list payloads", async () => {
    expect(() => createHttpEndpoint("  ", "t")).toThrow(/URL/);
    expect(() => createHttpEndpoint("https://x", "")).toThrow(/token/);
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
    const bad = createHttpEndpoint("https://x", "t", async () => ({
      status: 200,
      body: utf8Encode(JSON.stringify({ not: "an array" })),
    }));
    await expect(bad.list("o/")).rejects.toThrow(/not an array/);
    const filtered = createHttpEndpoint("https://x", "t", async () => ({
      status: 200,
      body: utf8Encode(JSON.stringify([{ key: "a", size: 1, etag: "e" }, { nope: true }])),
    }));
    expect(await filtered.list("o/")).toEqual([{ key: "a", size: 1, etag: "e" }]);
  });
});
