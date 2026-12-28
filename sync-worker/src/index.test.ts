import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import { FakeR2Bucket } from "./fake-r2";
import { handleFetch } from "./index";
import type { WorkerEnv } from "./index";

const TOKEN = "secret-token-123";

function makeEnv(pageSize = 1000): WorkerEnv {
  return { BUCKET: new FakeR2Bucket(pageSize), AUTH_TOKEN: TOKEN, USER_ID: "alice" };
}

function req(method: string, path: string, token: string | null = TOKEN, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  if (token !== null) headers.set("authorization", `Bearer ${token}`);
  const { headers: _headers, ...rest } = init;
  return new Request(`https://sync.example${path}`, { method, headers, ...rest });
}

async function put(env: WorkerEnv, key: string, text: string): Promise<Response> {
  return handleFetch(
    req("PUT", `/v1/obj/${key}`, TOKEN, {
      body: new TextEncoder().encode(text),
      headers: { "content-type": "application/octet-stream" },
    }),
    env,
  );
}

describe("sync worker", () => {
  it("rejects missing or wrong bearer tokens and unconfigured secrets", async () => {
    const env = makeEnv();
    expect((await handleFetch(req("GET", "/v1/list", null), env)).status).toBe(401);
    expect((await handleFetch(req("GET", "/v1/list", "wrong-token-1234"), env)).status).toBe(401);
    expect((await handleFetch(req("GET", "/v1/list", `${TOKEN}x`), env)).status).toBe(401);
    expect((await handleFetch(req("GET", "/v1/list", TOKEN), { ...env, AUTH_TOKEN: "" })).status).toBe(500);
    expect((await handleFetch(req("GET", "/v1/list", TOKEN), { ...env, USER_ID: "../x" })).status).toBe(500);
  });

  it("scopes puts and gets under u/{USER_ID}/ and round-trips bytes", async () => {
    const env = makeEnv();
    const putRes = await put(env, "o/outline-1/dev/d1/1.bin", "hello bytes");
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { etag: string; size: number };
    expect(putJson.size).toBe(11);
    expect(putJson.etag).toMatch(/^[0-9a-f]+$/);
    expect([...(env.BUCKET as FakeR2Bucket).objects.keys()]).toEqual(["u/alice/o/outline-1/dev/d1/1.bin"]);

    const getRes = await handleFetch(req("GET", "/v1/obj/o/outline-1/dev/d1/1.bin"), env);
    expect(getRes.status).toBe(200);
    expect(new TextDecoder().decode(await getRes.arrayBuffer())).toBe("hello bytes");
    expect(getRes.headers.get("etag")).toBe(putJson.etag);

    expect((await handleFetch(req("GET", "/v1/obj/o/missing/x"), env)).status).toBe(404);
  });

  it("scopes list to the user prefix, strips it, sorts keys and paginates", async () => {
    const env = makeEnv(2);
    await put(env, "o/b/snapshot.json", "{}");
    await put(env, "o/a/dev/d/1.bin", "1");
    await put(env, "o/a/dev/d/2.bin", "2");
    await put(env, "o/a/dev/d/index.json", "{\"seq\":2}");
    await put(env, "other/x", "x");
    await env.BUCKET.put("u/bob/o/b/snapshot.json", new TextEncoder().encode("{}"));

    const res = await handleFetch(req("GET", "/v1/list?prefix=o/"), env);
    expect(res.status).toBe(200);
    const list = (await res.json()) as Array<{ key: string; size: number; etag: string }>;
    expect(list.map((e) => e.key)).toEqual([
      "o/a/dev/d/1.bin",
      "o/a/dev/d/2.bin",
      "o/a/dev/d/index.json",
      "o/b/snapshot.json",
    ]);
    expect(list.find((e) => e.key === "o/a/dev/d/index.json")!.size).toBe(9);
    expect(list.every((e) => /^[0-9a-f]+$/.test(e.etag))).toBe(true);

    const aOnly = (await (await handleFetch(req("GET", "/v1/list?prefix=o/a/"), env)).json()) as Array<{
      key: string;
    }>;
    expect(aOnly.map((e) => e.key)).toEqual([
      "o/a/dev/d/1.bin",
      "o/a/dev/d/2.bin",
      "o/a/dev/d/index.json",
    ]);

    const empty = await handleFetch(req("GET", "/v1/list"), env);
    expect(empty.status).toBe(200);
    expect(((await empty.json()) as unknown[]).length).toBe(5);
  });

  it("returns 304 on matching If-None-Match and otherwise returns the blob", async () => {
    const env = makeEnv();
    const putJson = (await (await put(env, "k/a", "abc")).json()) as { etag: string };
    const notModified = await handleFetch(
      req("GET", "/v1/obj/k/a", TOKEN, { headers: { "if-none-match": `"${putJson.etag}"` } }),
      env,
    );
    expect(notModified.status).toBe(304);
    expect(await notModified.text()).toBe("");

    const weak = await handleFetch(
      req("GET", "/v1/obj/k/a", TOKEN, { headers: { "if-none-match": `W/"${putJson.etag}"` } }),
      env,
    );
    expect(weak.status).toBe(304);

    const wildcard = await handleFetch(
      req("GET", "/v1/obj/k/a", TOKEN, { headers: { "if-none-match": "*" } }),
      env,
    );
    expect(wildcard.status).toBe(304);

    const changed = await handleFetch(
      req("GET", "/v1/obj/k/a", TOKEN, { headers: { "if-none-match": "\"deadbeef\"" } }),
      env,
    );
    expect(changed.status).toBe(200);
    expect(await changed.text()).toBe("abc");
  });

  it("rejects path traversal, bad keys, bad prefixes, empty bodies and huge blobs", async () => {
    const env = makeEnv();
    // URL normalisation collapses a literal ".." before the worker sees it; the
    // result is an ordinary lookup, never an escape from the user prefix.
    const traversalDirect = await handleFetch(req("GET", "/v1/obj/o/../other/x"), env);
    expect(traversalDirect.status).toBe(404);
    const traversalEncoded = await handleFetch(req("GET", "/v1/obj/o/..%2fother/x"), env);
    expect(traversalEncoded.status).toBe(400);
    const encodedSlash = await handleFetch(req("GET", "/v1/obj/o%2f..%2fother"), env);
    expect(encodedSlash.status).toBe(400);
    expect((await handleFetch(req("GET", "/v1/obj/"), env)).status).toBe(400);
    expect((await handleFetch(req("GET", "/v1/obj/.hidden"), env)).status).toBe(400);
    expect((await handleFetch(req("GET", "/v1/list?prefix=../"), env)).status).toBe(400);
    expect((await handleFetch(req("GET", "/v1/list?prefix=o/%2e%2e/"), env)).status).toBe(400);

    const empty = await handleFetch(req("PUT", "/v1/obj/k/empty", TOKEN, { body: new Uint8Array(0) }), env);
    expect(empty.status).toBe(400);
    const tooLarge = await handleFetch(
      req("PUT", "/v1/obj/k/big", TOKEN, { headers: { "content-length": String(21 * 1024 * 1024) } }),
      env,
    );
    expect(tooLarge.status).toBe(413);
  });

  it("issues D1 tokens, scopes them to their user, and revokes them", async () => {
    const db = new FakeD1();
    const env: WorkerEnv = {
      BUCKET: new FakeR2Bucket(),
      DB: db,
      AUTH_TOKEN: TOKEN,
      USER_ID: "admin",
    };
    const issued = await handleFetch(
      req("POST", "/v1/admin/tokens", TOKEN, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: "bob", label: "laptop" }),
      }),
      env,
    );
    expect(issued.status).toBe(200);
    const { token } = (await issued.json()) as { token: string };
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const me = await handleFetch(req("GET", "/v1/me", token), env);
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ userId: "bob", legacy: false });

    const putBob = await handleFetch(
      req("PUT", "/v1/obj/o/b/1.bin", token, { body: new Uint8Array([1, 2, 3]) }),
      env,
    );
    expect(putBob.status).toBe(200);
    expect([...(env.BUCKET as FakeR2Bucket).objects.keys()]).toEqual(["u/bob/o/b/1.bin"]);

    const listBob = await handleFetch(req("GET", "/v1/list?prefix=o/", token), env);
    expect(listBob.status).toBe(200);
    expect(((await listBob.json()) as Array<{ key: string }>).map((e) => e.key)).toEqual(["o/b/1.bin"]);

    const nonLegacyAdmin = await handleFetch(
      req("POST", "/v1/admin/tokens", token, { body: JSON.stringify({ userId: "eve" }) }),
      env,
    );
    expect(nonLegacyAdmin.status).toBe(403);

    const revoke = await handleFetch(req("POST", "/v1/tokens/revoke", token), env);
    expect(revoke.status).toBe(204);
    expect((await handleFetch(req("GET", "/v1/list", token), env)).status).toBe(401);
    expect((await handleFetch(req("POST", "/v1/tokens/revoke", TOKEN), env)).status).toBe(400);
  });

  it("runs the GitHub OAuth device flow end to end and returns a usable token once", async () => {
    const db = new FakeD1();
    const fetchCalls: string[] = [];
    const env: WorkerEnv = {
      BUCKET: new FakeR2Bucket(),
      DB: db,
      OAUTH_CLIENT_ID: "client-id",
      OAUTH_CLIENT_SECRET: "client-secret",
      OAUTH_STATE_SECRET: "state-secret",
      OAUTH_PROVIDER_URL: "https://github.example",
      OAUTH_API_URL: "https://api.github.example",
      PUBLIC_URL: "https://sync.example",
      FETCH: async (input) => {
        const url = String(input);
        fetchCalls.push(url);
        if (url.endsWith("/login/oauth/access_token")) {
          return new Response(JSON.stringify({ access_token: "gho_token" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.endsWith("/user")) {
          return new Response(JSON.stringify({ id: 4242, login: "alice" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        throw new Error(`unexpected fetch ${url}`);
      },
    };

    const status = await handleFetch(req("GET", "/auth/status", null), env);
    expect(await status.json()).toEqual({ oauth: true });

    const start = await handleFetch(req("POST", "/auth/device", null), env);
    expect(start.status).toBe(200);
    const started = (await start.json()) as { deviceCode: string; authUrl: string };
    expect(started.authUrl).toMatch(/^https:\/\/sync\.example\/auth\/verify\?code=/);
    const verifyUrl = new URL(started.authUrl);

    const verify = await handleFetch(
      new Request(`https://sync.example${verifyUrl.pathname}${verifyUrl.search}`),
      env,
    );
    expect(verify.status).toBe(302);
    const authorize = new URL(verify.headers.get("location")!);
    expect(authorize.hostname).toBe("github.example");
    const state = authorize.searchParams.get("state")!;
    expect(authorize.searchParams.get("redirect_uri")).toBe("https://sync.example/auth/callback");

    const callback = await handleFetch(
      new Request(`https://sync.example/auth/callback?code=gh_code&state=${encodeURIComponent(state)}`),
      env,
    );
    expect(callback.status).toBe(200);
    expect(await callback.text()).toContain("Return to au-outline");

    const pending = await handleFetch(
      req("POST", "/auth/poll", null, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceCode: started.deviceCode }),
      }),
      env,
    );
    expect(pending.status).toBe(200);
    const completed = (await pending.json()) as { token: string; userId: string };
    expect(completed.userId).toBe("gh-4242");
    expect(completed.token).toMatch(/^[0-9a-f]{64}$/);

    const pollAgain = await handleFetch(
      req("POST", "/auth/poll", null, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceCode: started.deviceCode }),
      }),
      env,
    );
    expect(pollAgain.status).toBe(404);

    const put = await handleFetch(
      req("PUT", "/v1/obj/o/a/1.bin", completed.token, { body: new Uint8Array([9]) }),
      env,
    );
    expect(put.status).toBe(200);
    expect([...(env.BUCKET as FakeR2Bucket).objects.keys()]).toEqual(["u/gh-4242/o/a/1.bin"]);
    expect(fetchCalls.some((u) => u.endsWith("/login/oauth/access_token"))).toBe(true);
    expect(fetchCalls.some((u) => u.endsWith("/user"))).toBe(true);
  });

  it("rejects bad OAuth state and reports unconfigured OAuth", async () => {
    const db = new FakeD1();
    const env: WorkerEnv = {
      BUCKET: new FakeR2Bucket(),
      DB: db,
      OAUTH_CLIENT_ID: "id",
      OAUTH_CLIENT_SECRET: "secret",
      OAUTH_STATE_SECRET: "state",
    };
    const bad = await handleFetch(
      new Request("https://sync.example/auth/callback?code=x&state=forged"),
      env,
    );
    expect(bad.status).toBe(400);
    const unconfigured = await handleFetch(req("POST", "/auth/device", null), {
      BUCKET: new FakeR2Bucket(),
    });
    expect(unconfigured.status).toBe(503);
    const status = await handleFetch(req("GET", "/auth/status", null), { BUCKET: new FakeR2Bucket() });
    expect(await status.json()).toEqual({ oauth: false });
  });

  it("deletes a remote outline and supports optional CORS for one origin", async () => {
    const env: WorkerEnv = {
      ...makeEnv(),
      CORS_ORIGIN: "https://app.example",
    };
    await put(env, "o/a/dev/d/1.bin", "a");
    await put(env, "o/b/dev/d/1.bin", "b");
    const deleted = await handleFetch(
      req("POST", "/v1/delete-outline", TOKEN, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ outlineId: "a" }),
      }),
      env,
    );
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ deleted: 1 });
    expect([...(env.BUCKET as FakeR2Bucket).objects.keys()]).toEqual(["u/alice/o/b/dev/d/1.bin"]);

    const preflight = await handleFetch(
      new Request("https://sync.example/v1/list", {
        method: "OPTIONS",
        headers: { origin: "https://app.example" },
      }),
      env,
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("https://app.example");
    const wrongOrigin = await handleFetch(
      new Request("https://sync.example/v1/list", {
        method: "OPTIONS",
        headers: { origin: "https://evil.example" },
      }),
      env,
    );
    expect(wrongOrigin.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("deletes objects and returns 405 for unsupported methods", async () => {
    const env = makeEnv();
    await put(env, "o/a/dev/d/1.bin", "bytes");
    const del = await handleFetch(req("DELETE", "/v1/obj/o/a/dev/d/1.bin"), env);
    expect(del.status).toBe(204);
    expect((await handleFetch(req("GET", "/v1/obj/o/a/dev/d/1.bin"), env)).status).toBe(404);
    // Deleting a missing key is idempotent.
    expect((await handleFetch(req("DELETE", "/v1/obj/o/a/dev/d/1.bin"), env)).status).toBe(204);
    const deleteNoAuth = await handleFetch(req("DELETE", "/v1/obj/o/a/dev/d/1.bin", null), env);
    expect(deleteNoAuth.status).toBe(401);
    const postList = await handleFetch(req("POST", "/v1/list"), env);
    expect(postList.status).toBe(405);
    expect((await handleFetch(req("GET", "/v1/nope"), env)).status).toBe(404);
    const postObj = await handleFetch(req("POST", "/v1/obj/k/a"), env);
    expect(postObj.headers.get("allow")).toBe("GET, PUT, DELETE");
  });
});
