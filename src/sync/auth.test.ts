import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ServerAuthError,
  fetchAdminOverview,
  fetchServerConfig,
  isAdminUser,
  loginDeviceWithPassword,
  logoutDevice,
  setAdminUserDisabled,
  signupWithPassword,
  updateAdminUserRole,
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

  it("parses admin overview and sends role/disable requests", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const overview = {
      generatedAt: 10,
      server: {
        userCount: 2,
        activeUserCount: 2,
        disabledUserCount: 0,
        adminCount: 1,
        superadminCount: 1,
        totalStorageBytes: 1024,
        totalUpdateBytes: 512,
        totalSnapshotBytes: 512,
        totalOutlineCount: 1,
        totalDeletedOutlines: 0,
        totalSessionCount: 2,
        totalDeviceCount: 1,
        blobDiskBytes: 512,
        blobFileCount: 1,
        quotaBytes: 1073741824,
        signupEnabled: true,
        tombstoneDays: 30,
      },
      users: [
        {
          id: "usr_1",
          username: "alice",
          role: "admin",
          createdAt: 1,
          disabledAt: null,
          storageBytes: 1024,
          updateBytes: 512,
          snapshotBytes: 512,
          updateCount: 1,
          snapshotCount: 1,
          outlineCount: 1,
          deletedOutlineCount: 0,
          activeSessionCount: 1,
          activeDeviceCount: 1,
          lastActiveAt: 5,
        },
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init: init ?? {} });
        if (String(input).endsWith("/api/admin/overview")) {
          return new Response(JSON.stringify(overview), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    const data = await fetchAdminOverview("https://notes.example.com");
    expect(data.server.totalStorageBytes).toBe(1024);
    expect(data.users[0]!.username).toBe("alice");
    expect(isAdminUser({ id: "u", username: "a", role: "admin" })).toBe(true);
    expect(isAdminUser({ id: "u", username: "a", role: "user" })).toBe(false);
    expect(isAdminUser(null)).toBe(false);

    await updateAdminUserRole("https://notes.example.com", "usr_1", "superadmin");
    expect(calls[1]!.url).toBe("https://notes.example.com/api/admin/users/usr_1/role");
    expect(calls[1]!.init.method).toBe("PATCH");
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ role: "superadmin" });

    await setAdminUserDisabled("https://notes.example.com", "usr_1", true);
    expect(calls[2]!.url).toBe("https://notes.example.com/api/admin/users/usr_1/disable");
    expect(calls[2]!.init.method).toBe("POST");
    await setAdminUserDisabled("https://notes.example.com", "usr_1", false);
    expect(calls[3]!.url).toBe("https://notes.example.com/api/admin/users/usr_1/enable");
  });
});
