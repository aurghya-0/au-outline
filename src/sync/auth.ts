import { z } from "zod";
import { defaultSyncHttp, normalizeSyncUrl } from "./transport";

export interface AuthUser {
  id: string;
  username: string;
  createdAt?: number;
}

export interface ServerConfig {
  signupEnabled: boolean;
}

export interface AccountSession {
  id: string;
  current: boolean;
  createdAt: number;
  expiresAt: number;
  userAgent: string | null;
  ip: string | null;
}

export interface ServerDevice {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
}

export class ServerAuthError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const UserSchema = z.object({
  id: z.string(),
  username: z.string(),
  createdAt: z.number().optional(),
});
const MeSchema = z.object({ user: UserSchema, auth: z.string() });
const LoginSchema = z.object({ user: UserSchema });
const ConfigSchema = z.object({ signupEnabled: z.boolean() });
const AccountSessionSchema = z.object({
  id: z.string(),
  current: z.boolean(),
  createdAt: z.number(),
  expiresAt: z.number(),
  userAgent: z.string().nullable(),
  ip: z.string().nullable(),
});
const SessionsSchema = z.object({ sessions: z.array(AccountSessionSchema) });
const DeviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.number(),
  lastSeenAt: z.number().nullable(),
  revokedAt: z.number().nullable(),
});
const DeviceListSchema = z.object({ devices: z.array(DeviceSchema) });
const DeviceCreateSchema = z.object({ device: DeviceSchema, token: z.string() });
const DeviceLoginSchema = z.object({ user: UserSchema, device: DeviceSchema, token: z.string() });

export interface DeviceLoginResult {
  user: AuthUser;
  device: ServerDevice;
  token: string;
}

function apiUrl(baseUrl: string, path: string): string {
  const base = normalizeSyncUrl(baseUrl);
  if (!base) throw new Error("sync server URL is empty");
  return `${base}${path}`;
}

async function readJson(res: Response): Promise<unknown> {
  if (res.status === 204) return null;
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function statusErrorFrom(status: number, body: unknown, what: string): ServerAuthError {
  const detail =
    typeof body === "object" && body !== null && "error" in body && typeof body.error === "string"
      ? `: ${body.error}`
      : "";
  return new ServerAuthError(status, `${what} failed (HTTP ${status})${detail}`);
}

function statusError(res: Response, body: unknown, what: string): ServerAuthError {
  return statusErrorFrom(res.status, body, what);
}

function decodeJsonBytes(body: Uint8Array | null | undefined): unknown {
  if (!body || body.length === 0) return null;
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
}

async function request(
  baseUrl: string,
  path: string,
  init: { method?: string; json?: unknown } = {},
): Promise<{ res: Response; body: unknown }> {
  const headers: Record<string, string> = {};
  let body: string | undefined;
  if (init.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(init.json);
  }
  const res = await fetch(apiUrl(baseUrl, path), {
    method: init.method ?? "GET",
    headers,
    body,
    credentials: "include",
  });
  const parsed = await readJson(res);
  return { res, body: parsed };
}

export async function fetchServerConfig(baseUrl: string): Promise<ServerConfig> {
  const { res, body } = await request(baseUrl, "/api/config");
  if (!res.ok) throw statusError(res, body, "load server config");
  return ConfigSchema.parse(body);
}

export async function signupWithPassword(
  baseUrl: string,
  username: string,
  password: string,
): Promise<AuthUser> {
  const { res, body } = await request(baseUrl, "/api/auth/signup", {
    method: "POST",
    json: { username, password },
  });
  if (!res.ok) throw statusError(res, body, "create account");
  return LoginSchema.parse(body).user;
}

export async function fetchCurrentUser(baseUrl: string): Promise<AuthUser | null> {
  const { res, body } = await request(baseUrl, "/api/auth/me");
  if (res.status === 401) return null;
  if (!res.ok) throw statusError(res, body, "check session");
  return MeSchema.parse(body).user;
}

export async function loginWithPassword(
  baseUrl: string,
  username: string,
  password: string,
): Promise<AuthUser> {
  const { res, body } = await request(baseUrl, "/api/auth/login", {
    method: "POST",
    json: { username, password },
  });
  if (!res.ok) throw statusError(res, body, "sign in");
  return LoginSchema.parse(body).user;
}

export async function logoutAccount(baseUrl: string): Promise<void> {
  const { res, body } = await request(baseUrl, "/api/auth/logout", { method: "POST" });
  if (!res.ok) throw statusError(res, body, "sign out");
}

/** Desktop login: exchanges username/password for a device token via the Rust HTTP bridge. */
export async function loginDeviceWithPassword(
  baseUrl: string,
  username: string,
  password: string,
  deviceName: string,
): Promise<DeviceLoginResult> {
  const base = normalizeSyncUrl(baseUrl);
  if (!base) throw new Error("sync server URL is empty");
  const res = await defaultSyncHttp({
    method: "POST",
    url: `${base}/api/auth/device-token`,
    token: "",
    body: new TextEncoder().encode(JSON.stringify({ username, password, deviceName })),
    contentType: "application/json",
  });
  const body = decodeJsonBytes(res.body);
  if (res.status < 200 || res.status >= 300) throw statusErrorFrom(res.status, body, "sign in");
  return DeviceLoginSchema.parse(body);
}

/** Desktop sign-out: revokes the bearer device token on the server (best-effort). */
export async function logoutDevice(baseUrl: string, token: string): Promise<void> {
  const base = normalizeSyncUrl(baseUrl);
  if (!base) return;
  const res = await defaultSyncHttp({
    method: "POST",
    url: `${base}/api/auth/logout`,
    token,
  });
  if (res.status < 200 || res.status >= 300) {
    throw statusErrorFrom(res.status, decodeJsonBytes(res.body), "sign out");
  }
}

export async function listSessions(baseUrl: string): Promise<AccountSession[]> {
  const { res, body } = await request(baseUrl, "/api/account/sessions");
  if (!res.ok) throw statusError(res, body, "list sessions");
  return SessionsSchema.parse(body).sessions;
}

export async function revokeSession(baseUrl: string, id: string): Promise<void> {
  const { res, body } = await request(baseUrl, `/api/account/sessions/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.ok) throw statusError(res, body, "revoke session");
}

export async function updateAccountUsername(
  baseUrl: string,
  username: string,
): Promise<AuthUser> {
  const { res, body } = await request(baseUrl, "/api/account", {
    method: "PATCH",
    json: { username },
  });
  if (!res.ok) throw statusError(res, body, "update account");
  return LoginSchema.parse(body).user;
}

export async function changeAccountPassword(
  baseUrl: string,
  currentPassword: string,
  newPassword: string,
): Promise<AuthUser> {
  const { res, body } = await request(baseUrl, "/api/account/password", {
    method: "POST",
    json: { currentPassword, newPassword },
  });
  if (!res.ok) throw statusError(res, body, "change password");
  return LoginSchema.parse(body).user;
}

export async function deleteAccount(baseUrl: string, password: string): Promise<void> {
  const { res, body } = await request(baseUrl, "/api/account/delete", {
    method: "POST",
    json: { password },
  });
  if (!res.ok) throw statusError(res, body, "delete account");
}

export async function listDevices(baseUrl: string): Promise<ServerDevice[]> {
  const { res, body } = await request(baseUrl, "/api/devices");
  if (!res.ok) throw statusError(res, body, "list devices");
  return DeviceListSchema.parse(body).devices;
}

export async function createDevice(
  baseUrl: string,
  name: string,
): Promise<{ device: ServerDevice; token: string }> {
  const { res, body } = await request(baseUrl, "/api/devices", {
    method: "POST",
    json: { name },
  });
  if (!res.ok) throw statusError(res, body, "create device");
  return DeviceCreateSchema.parse(body);
}

export async function revokeDevice(baseUrl: string, id: string): Promise<void> {
  const { res, body } = await request(baseUrl, `/api/devices/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.ok) throw statusError(res, body, "revoke device");
}
