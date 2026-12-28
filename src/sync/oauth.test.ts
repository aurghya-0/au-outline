import { describe, expect, it } from "vitest";
import {
  oauthStatus,
  pollDeviceLogin,
  revokeToken,
  startDeviceLogin,
  waitForDeviceLogin,
} from "./oauth";
import type { SyncHttpRequest, SyncHttpResponse } from "./transport";

function jsonResponse(status: number, body: unknown): SyncHttpResponse {
  return { status, body: new TextEncoder().encode(JSON.stringify(body)) };
}

describe("oauth device flow client", () => {
  it("starts login, polls pending then complete, and revokes tokens", async () => {
    const requests: SyncHttpRequest[] = [];
    let polls = 0;
    const http = async (request: SyncHttpRequest): Promise<SyncHttpResponse> => {
      requests.push(request);
      if (request.url.endsWith("/auth/status")) return jsonResponse(200, { oauth: true });
      if (request.url.endsWith("/auth/device")) {
        return jsonResponse(200, {
          deviceCode: "device-1",
          authUrl: "https://sync.example/auth/verify?code=ABCDEFGH",
          expiresIn: 600,
        });
      }
      if (request.url.endsWith("/auth/poll")) {
        polls++;
        return polls === 1
          ? jsonResponse(202, { status: "pending" })
          : jsonResponse(200, { status: "complete", token: "sync-token", userId: "gh-1" });
      }
      if (request.url.endsWith("/v1/tokens/revoke")) return { status: 204, body: null };
      throw new Error(`unexpected ${request.url}`);
    };

    expect(await oauthStatus("https://sync.example", http)).toBe(true);
    const start = await startDeviceLogin("https://sync.example", http);
    expect(start).toMatchObject({ deviceCode: "device-1", expiresIn: 600 });
    expect(await pollDeviceLogin("https://sync.example", "device-1", http)).toEqual({
      status: "pending",
    });
    expect(
      await waitForDeviceLogin("https://sync.example", "device-1", {
        http,
        intervalMs: 0,
        timeoutMs: 1000,
      }),
    ).toEqual({ token: "sync-token", userId: "gh-1" });
    await revokeToken("https://sync.example", "sync-token", http);
    const revoke = requests.find((r) => r.url.endsWith("/v1/tokens/revoke"))!;
    expect(revoke.token).toBe("sync-token");
    const poll = requests.find((r) => r.url.endsWith("/auth/poll"))!;
    expect(JSON.parse(new TextDecoder().decode(poll.body))).toEqual({ deviceCode: "device-1" });
    expect(poll.contentType).toBe("application/json");
  });

  it("surfaces server errors and times out pending logins", async () => {
    const errorHttp = async (): Promise<SyncHttpResponse> => jsonResponse(503, { error: "oauth is not configured" });
    await expect(startDeviceLogin("https://sync.example", errorHttp)).rejects.toThrow(
      /HTTP 503.*oauth is not configured/,
    );
    await expect(oauthStatus("https://sync.example", errorHttp)).resolves.toBe(false);
    await expect(revokeToken("https://sync.example", "t", errorHttp)).rejects.toThrow(/HTTP 503/);

    const pendingHttp = async (): Promise<SyncHttpResponse> => jsonResponse(202, {});
    await expect(
      waitForDeviceLogin("https://sync.example", "d", { http: pendingHttp, intervalMs: 0, timeoutMs: 5 }),
    ).rejects.toThrow(/timed out/);
  });
});
