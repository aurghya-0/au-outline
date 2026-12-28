import { defaultSyncHttp } from "./transport";
import type { SyncHttpFn } from "./transport";

export interface OAuthDeviceStart {
  deviceCode: string;
  authUrl: string;
  expiresIn: number;
}

export type OAuthPollResult =
  | { status: "pending" }
  | { status: "complete"; token: string; userId: string };

async function errorDetail(response: Uint8Array | null | undefined): Promise<string> {
  if (!response || response.length === 0) return "";
  try {
    const parsed = JSON.parse(new TextDecoder().decode(response)) as { error?: unknown };
    return typeof parsed.error === "string" ? `: ${parsed.error}` : "";
  } catch {
    return "";
  }
}

async function oauthRequest(
  baseUrl: string,
  path: string,
  init: { method: "GET" | "POST"; token?: string; json?: unknown },
  http: SyncHttpFn,
) {
  const res = await http({
    method: init.method,
    url: `${baseUrl}${path}`,
    token: init.token ?? "",
    body: init.json === undefined ? undefined : new TextEncoder().encode(JSON.stringify(init.json)),
    contentType: init.json === undefined ? undefined : "application/json",
  });
  return res;
}

export async function oauthStatus(
  baseUrl: string,
  http: SyncHttpFn = defaultSyncHttp,
): Promise<boolean> {
  const res = await oauthRequest(baseUrl, "/auth/status", { method: "GET" }, http);
  if (res.status !== 200 || !res.body) return false;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(res.body)) as { oauth?: unknown };
    return parsed.oauth === true;
  } catch {
    return false;
  }
}

export async function startDeviceLogin(
  baseUrl: string,
  http: SyncHttpFn = defaultSyncHttp,
): Promise<OAuthDeviceStart> {
  const res = await oauthRequest(baseUrl, "/auth/device", { method: "POST" }, http);
  if (res.status !== 200 || !res.body) {
    throw new Error(`sign-in start failed (HTTP ${res.status})${await errorDetail(res.body)}`);
  }
  const parsed = JSON.parse(new TextDecoder().decode(res.body)) as Partial<OAuthDeviceStart>;
  if (typeof parsed.deviceCode !== "string" || typeof parsed.authUrl !== "string") {
    throw new Error("sign-in response is invalid");
  }
  return {
    deviceCode: parsed.deviceCode,
    authUrl: parsed.authUrl,
    expiresIn: typeof parsed.expiresIn === "number" ? parsed.expiresIn : 600,
  };
}

export async function pollDeviceLogin(
  baseUrl: string,
  deviceCode: string,
  http: SyncHttpFn = defaultSyncHttp,
): Promise<OAuthPollResult> {
  const res = await oauthRequest(
    baseUrl,
    "/auth/poll",
    { method: "POST", json: { deviceCode } },
    http,
  );
  if (res.status === 202) return { status: "pending" };
  if (res.status === 200 && res.body) {
    const parsed = JSON.parse(new TextDecoder().decode(res.body)) as {
      status?: unknown;
      token?: unknown;
      userId?: unknown;
    };
    if (parsed.status === "complete" && typeof parsed.token === "string" && typeof parsed.userId === "string") {
      return { status: "complete", token: parsed.token, userId: parsed.userId };
    }
    throw new Error("sign-in response is invalid");
  }
  throw new Error(`sign-in failed (HTTP ${res.status})${await errorDetail(res.body)}`);
}

export async function waitForDeviceLogin(
  baseUrl: string,
  deviceCode: string,
  opts: { intervalMs?: number; timeoutMs?: number; http?: SyncHttpFn } = {},
): Promise<{ token: string; userId: string }> {
  const intervalMs = opts.intervalMs ?? 1000;
  const timeoutMs = opts.timeoutMs ?? 10 * 60 * 1000;
  const http = opts.http ?? defaultSyncHttp;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await pollDeviceLogin(baseUrl, deviceCode, http);
    if (result.status === "complete") return { token: result.token, userId: result.userId };
    if (Date.now() >= deadline) throw new Error("sign-in timed out");
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

export async function revokeToken(
  baseUrl: string,
  token: string,
  http: SyncHttpFn = defaultSyncHttp,
): Promise<void> {
  const res = await oauthRequest(
    baseUrl,
    "/v1/tokens/revoke",
    { method: "POST", token },
    http,
  );
  if (res.status === 204) return;
  throw new Error(`revoke failed (HTTP ${res.status})${await errorDetail(res.body)}`);
}
