import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ServerAuthError,
  fetchServerConfig,
  loginDeviceWithPassword,
  logoutDevice,
  signupWithPassword,
} from "./auth";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("desktop device auth client", () => {
  it("posts credentials and parses the device token response", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init: init ?? {} });
        return new Response(
          JSON.stringify({
            user: { id: "usr_1", username: "alice" },
            device: {
              id: "dev_1",
              name: "Desk",
              createdAt: 1,
              lastSeenAt: null,
              revokedAt: null,
            },
            token: "auo_test",
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const result = await loginDeviceWithPassword("https://notes.example.com", "alice", "secret", "Desk");
    expect(calls[0]!.url).toBe("https://notes.example.com/api/auth/device-token");
    expect(calls[0]!.init.method).toBe("POST");
    expect(new Headers(calls[0]!.init.headers as HeadersInit).get("content-type")).toBe(
      "application/json",
    );
    const sent = JSON.parse(new TextDecoder().decode(calls[0]!.init.body as ArrayBuffer)) as Record<
      string,
      unknown
    >;
    expect(sent).toEqual({ username: "alice", password: "secret", deviceName: "Desk" });
    expect(result.token).toBe("auo_test");
    expect(result.user.username).toBe("alice");
    expect(result.device.name).toBe("Desk");
  });

  it("reads server signup config and posts open signup", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init: init ?? {} });
        if (String(input).endsWith("/api/config")) {
          return new Response(JSON.stringify({ signupEnabled: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({ user: { id: "usr_2", username: "new_user", createdAt: 2 } }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }),
    );
    expect(await fetchServerConfig("https://notes.example.com")).toEqual({ signupEnabled: true });
    const user = await signupWithPassword("https://notes.example.com", "new_user", "long-password");
    expect(user.username).toBe("new_user");
    expect(calls[0]!.url).toBe("https://notes.example.com/api/config");
    expect(calls[1]!.url).toBe("https://notes.example.com/api/auth/signup");
    expect(calls[1]!.init.method).toBe("POST");
  });

  it("surfaces auth errors and sends bearer logout", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "invalid username or password" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    await expect(
      loginDeviceWithPassword("https://notes.example.com", "alice", "wrong", "Desk"),
    ).rejects.toThrow(ServerAuthError);

    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init: init ?? {} });
        return new Response(null, { status: 204 });
      }),
    );
    await logoutDevice("https://notes.example.com", "auo_test");
    expect(calls[0]!.url).toBe("https://notes.example.com/api/auth/logout");
    expect(new Headers(calls[0]!.init.headers as HeadersInit).get("authorization")).toBe(
      "Bearer auo_test",
    );
  });
});
