import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type SyncApp } from "./app";
import { createUser } from "./auth";
import { BlobStore } from "./blobs";
import { migrate } from "./migrations";
import { PGliteDb } from "./pglite";

const ORIGIN = "http://localhost:4173";
let dir: string;
let db: PGliteDb;
let app: SyncApp;
let cookie = "";

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (cookie && !headers.has("cookie")) headers.set("cookie", cookie);
  return app.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }));
}

async function login(username = "tester", password = "test-password"): Promise<string> {
  const res = await app.fetch(
    new Request(`${ORIGIN}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ username, password }),
    }),
  );
  expect(res.status).toBe(200);
  const setCookie = res.headers.get("set-cookie");
  expect(setCookie).toBeTruthy();
  return setCookie!.split(";")[0]!;
}

async function putUpdate(
  outlineId: string,
  deviceId: string,
  seq: number,
  body: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return request(`/api/outlines/${outlineId}/updates/${deviceId}/${seq}`, {
    method: "PUT",
    headers: { "content-type": "application/octet-stream", ...headers },
    body: new TextEncoder().encode(body),
  });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "au-outline-sync-"));
  db = new PGliteDb();
  await migrate(db);
  await createUser(db, "tester", "test-password");
  app = createApp({
    db,
    blobs: new BlobStore(join(dir, "blobs")),
    config: { publicUrl: ORIGIN, updateMaxBytes: 1024, snapshotMaxBytes: 4096 },
  });
  cookie = await login();
});

afterEach(async () => {
  await db.close();
  await rm(dir, { recursive: true, force: true });
});

describe("sync server auth", () => {
  it("serves health, requires auth and supports cookie login/logout", async () => {
    const health = await app.fetch(new Request(`${ORIGIN}/api/health`));
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const denied = await app.fetch(new Request(`${ORIGIN}/api/outlines`));
    expect(denied.status).toBe(401);

    const bad = await app.fetch(
      new Request(`${ORIGIN}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "tester", password: "wrong-password" }),
      }),
    );
    expect(bad.status).toBe(401);

    const me = await request("/api/auth/me");
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      user: { username: "tester" },
      auth: "session",
    });

    const logout = await request("/api/auth/logout", { method: "POST", headers: { origin: ORIGIN } });
    expect(logout.status).toBe(204);
    const after = await request("/api/auth/me");
    expect(after.status).toBe(401);
  });

  it("creates, lists and revokes bearer device tokens", async () => {
    const created = await request("/api/devices", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ name: "laptop" }),
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { device: { id: string; name: string }; token: string };
    expect(body.device.name).toBe("laptop");
    expect(body.token).toMatch(/^auo_/);

    const listed = await request("/api/devices");
    const listBody = (await listed.json()) as { devices: Array<{ id: string; token?: string }> };
    expect(listBody.devices.map((device) => device.id)).toContain(body.device.id);
    expect(JSON.stringify(listBody)).not.toContain(body.token);

    const withToken = await app.fetch(
      new Request(`${ORIGIN}/api/outlines`, { headers: { authorization: `Bearer ${body.token}` } }),
    );
    expect(withToken.status).toBe(200);

    const revoked = await request(`/api/devices/${body.device.id}`, {
      method: "DELETE",
      headers: { origin: ORIGIN },
    });
    expect(revoked.status).toBe(200);
    const afterRevoke = await app.fetch(
      new Request(`${ORIGIN}/api/outlines`, { headers: { authorization: `Bearer ${body.token}` } }),
    );
    expect(afterRevoke.status).toBe(401);
  });

  it("logs in a desktop device and revokes its token on logout", async () => {
    const bad = await app.fetch(
      new Request(`${ORIGIN}/api/auth/device-token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "tester", password: "wrong-password", deviceName: "desk" }),
      }),
    );
    expect(bad.status).toBe(401);

    const login = await app.fetch(
      new Request(`${ORIGIN}/api/auth/device-token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "tester", password: "test-password", deviceName: "desk" }),
      }),
    );
    expect(login.status).toBe(201);
    expect(login.headers.get("set-cookie")).toBeNull();
    const body = (await login.json()) as {
      user: { id: string; username: string };
      device: { id: string; name: string };
      token: string;
    };
    expect(body.user.username).toBe("tester");
    expect(body.device.name).toBe("desk");
    expect(body.token).toMatch(/^auo_/);

    const authorized = await app.fetch(
      new Request(`${ORIGIN}/api/outlines`, { headers: { authorization: `Bearer ${body.token}` } }),
    );
    expect(authorized.status).toBe(200);

    const logout = await app.fetch(
      new Request(`${ORIGIN}/api/auth/logout`, {
        method: "POST",
        headers: { authorization: `Bearer ${body.token}` },
      }),
    );
    expect(logout.status).toBe(204);
    const afterLogout = await app.fetch(
      new Request(`${ORIGIN}/api/outlines`, { headers: { authorization: `Bearer ${body.token}` } }),
    );
    expect(afterLogout.status).toBe(401);
  });

  it("rejects cross-origin mutations and enforces update limits", async () => {
    const cross = await putUpdate("outline-1", "dev-a", 1, "data", { origin: "https://evil.example" });
    expect(cross.status).toBe(403);

    const tooLarge = await putUpdate("outline-1", "dev-a", 1, "x".repeat(1025));
    expect(tooLarge.status).toBe(413);

    const empty = await putUpdate("outline-1", "dev-a", 1, "");
    expect(empty.status).toBe(400);
  });
});

describe("cursor sync feed", () => {
  it("orders opaque updates, deduplicates device seq and rejects conflicting reuse", async () => {
    const first = await putUpdate("outline-1", "dev-a", 1, "from-a");
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ cursor: 1, size: 6 });

    const duplicate = await putUpdate("outline-1", "dev-a", 1, "from-a");
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toMatchObject({ cursor: 1 });

    const conflict = await putUpdate("outline-1", "dev-a", 1, "different");
    expect(conflict.status).toBe(409);

    const second = await putUpdate("outline-1", "dev-b", 1, "from-b");
    expect(await second.json()).toMatchObject({ cursor: 2 });

    const changes = await request("/api/outlines/outline-1/changes?since=0");
    expect(changes.status).toBe(200);
    const body = (await changes.json()) as {
      cursor: number;
      snapshot: unknown;
      updates: Array<{ cursor: number; sha256: string; size: number }>;
      nextCursor: number;
    };
    expect(body.cursor).toBe(2);
    expect(body.snapshot).toBeNull();
    expect(body.updates.map((update) => update.cursor)).toEqual([1, 2]);
    expect(body.nextCursor).toBe(2);

    const update = await request("/api/outlines/outline-1/updates/2");
    expect(update.status).toBe(200);
    expect(new TextDecoder().decode(await update.arrayBuffer())).toBe("from-b");
    expect(update.headers.get("x-content-sha256")).toBe(body.updates[1]!.sha256);

    const listed = await request("/api/outlines");
    expect(await listed.json()).toMatchObject({
      outlines: [{ id: "outline-1", cursor: 2, deletedAt: null }],
    });

    const ahead = await request("/api/outlines/outline-1/changes?since=99");
    expect(ahead.status).toBe(409);
  });

  it("scopes outlines to the authenticated user", async () => {
    await putUpdate("private-outline", "dev-a", 1, "secret");
    await createUser(db, "other", "other-password");
    const otherCookie = await login("other", "other-password");
    const res = await app.fetch(
      new Request(`${ORIGIN}/api/outlines/private-outline/changes?since=0`, {
        headers: { cookie: otherCookie },
      }),
    );
    expect(res.status).toBe(404);
    const list = await app.fetch(
      new Request(`${ORIGIN}/api/outlines`, { headers: { cookie: otherCookie } }),
    );
    expect(await list.json()).toEqual({ outlines: [] });
  });

  it("serves snapshots, prunes covered updates and returns a delta afterwards", async () => {
    await putUpdate("outline-1", "dev-a", 1, "u1");
    await putUpdate("outline-1", "dev-a", 2, "u2");

    const snap = await request("/api/outlines/outline-1/snapshot?coversCursor=2", {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", origin: ORIGIN },
      body: new TextEncoder().encode("snapshot-two"),
    });
    expect(snap.status).toBe(200);
    const snapBody = (await snap.json()) as { cursor: number; sha256: string };
    expect(snapBody.cursor).toBe(2);

    const covered = await request("/api/outlines/outline-1/changes?since=0");
    const coveredBody = (await covered.json()) as {
      snapshot: { cursor: number; sha256: string } | null;
      updates: unknown[];
    };
    expect(coveredBody.snapshot).toMatchObject({ cursor: 2, sha256: snapBody.sha256 });
    expect(coveredBody.updates).toEqual([]);

    const snapshotBytes = await request("/api/outlines/outline-1/snapshot");
    expect(snapshotBytes.status).toBe(200);
    expect(new TextDecoder().decode(await snapshotBytes.arrayBuffer())).toBe("snapshot-two");

    await putUpdate("outline-1", "dev-b", 1, "u3");
    const delta = await request("/api/outlines/outline-1/changes?since=0");
    const deltaBody = (await delta.json()) as {
      snapshot: { cursor: number } | null;
      updates: Array<{ cursor: number }>;
      nextCursor: number;
    };
    expect(deltaBody.snapshot).toMatchObject({ cursor: 2 });
    expect(deltaBody.updates.map((update) => update.cursor)).toEqual([3]);
    expect(deltaBody.nextCursor).toBe(3);

    const staleSnap = await request("/api/outlines/outline-1/snapshot?coversCursor=1", {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", origin: ORIGIN },
      body: new TextEncoder().encode("stale-snapshot"),
    });
    expect(staleSnap.status).toBe(200);
    expect(await staleSnap.json()).toMatchObject({ cursor: 2, sha256: snapBody.sha256 });

    const invalidSnap = await request("/api/outlines/outline-1/snapshot?coversCursor=9", {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", origin: ORIGIN },
      body: new TextEncoder().encode("too-far"),
    });
    expect(invalidSnap.status).toBe(400);
  });

  it("records tombstones and blocks further writes to deleted outlines", async () => {
    await putUpdate("outline-1", "dev-a", 1, "before-delete");
    const deleted = await request("/api/outlines/outline-1", {
      method: "DELETE",
      headers: { origin: ORIGIN },
    });
    expect(deleted.status).toBe(200);
    const deletedBody = (await deleted.json()) as { deleted: boolean; deletedAt: number };
    expect(deletedBody.deleted).toBe(true);
    expect(typeof deletedBody.deletedAt).toBe("number");

    const listed = await request("/api/outlines");
    const body = (await listed.json()) as { outlines: Array<{ id: string; deletedAt: number | null }> };
    expect(body.outlines[0]?.deletedAt).toBe(deletedBody.deletedAt);

    expect((await putUpdate("outline-1", "dev-a", 2, "after")).status).toBe(410);
    expect((await request("/api/outlines/outline-1/changes?since=0")).status).toBe(410);
  });

  it("supports bounded long-poll waits for cursor changes", async () => {
    const idle = await request("/api/outlines/outline-wait/wait?since=0&timeout=20");
    expect(idle.status).toBe(404);

    await putUpdate("outline-wait", "dev-a", 1, "one");
    const immediate = await request("/api/outlines/outline-wait/wait?since=0&timeout=200");
    expect(await immediate.json()).toMatchObject({ cursor: 1, changed: true });

    const timeout = await request("/api/outlines/outline-wait/wait?since=1&timeout=20");
    expect(await timeout.json()).toMatchObject({ cursor: 1, changed: false });

    // Integration test exercises the server's real wait timeout/polling clock; fake timers would not
    // advance the HTTP handler's setTimeout in the PGlite-backed server loop.
    const pending = request("/api/outlines/outline-wait/wait?since=1&timeout=2000");
    await new Promise((resolve) => setTimeout(resolve, 50));
    await putUpdate("outline-wait", "dev-b", 1, "two");
    const waited = await pending;
    expect(await waited.json()).toMatchObject({ cursor: 2, changed: true });
  });
});
