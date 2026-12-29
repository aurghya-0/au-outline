import { z } from "zod";
import { defaultSyncHttp, normalizeSyncUrl } from "./transport";

export type UserRole = "user" | "admin" | "superadmin";

export interface AuthUser {
  id: string;
  username: string;
  role: UserRole;
  createdAt?: number;
}

export interface ServerConfig {
  signupEnabled: boolean;
}

export interface AdminUserSummary {
  id: string;
  username: string;
  role: UserRole;
  createdAt: number;
  disabledAt: number | null;
  storageBytes: number;
  updateBytes: number;
  snapshotBytes: number;
  updateCount: number;
  snapshotCount: number;
  outlineCount: number;
  deletedOutlineCount: number;
  activeSessionCount: number;
  activeDeviceCount: number;
  lastActiveAt: number | null;
}

export interface AdminServerSummary {
  userCount: number;
  activeUserCount: number;
  disabledUserCount: number;
  adminCount: number;
  superadminCount: number;
  totalStorageBytes: number;
  totalUpdateBytes: number;
  totalSnapshotBytes: number;
  totalOutlineCount: number;
  totalDeletedOutlines: number;
  totalSessionCount: number;
  totalDeviceCount: number;
  blobDiskBytes: number;
  blobFileCount: number;
  quotaBytes: number;
  signupEnabled: boolean;
  tombstoneDays: number;
}

export interface AdminOverview {
  generatedAt: number;
  server: AdminServerSummary;
  users: AdminUserSummary[];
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

export const RoleSchema = z.enum(["user", "admin", "superadmin"]);
const UserSchema = z.object({
  id: z.string(),
  username: z.string(),
  role: RoleSchema.default("user"),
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
const AdminUserSummarySchema = z.object({
  id: z.string(),
  username: z.string(),
  role: RoleSchema,
  createdAt: z.number(),
  disabledAt: z.number().nullable(),
  storageBytes: z.number(),
  updateBytes: z.number(),
  snapshotBytes: z.number(),
  updateCount: z.number(),
  snapshotCount: z.number(),
  outlineCount: z.number(),
  deletedOutlineCount: z.number(),
  activeSessionCount: z.number(),
  activeDeviceCount: z.number(),
  lastActiveAt: z.number().nullable(),
});
const AdminServerSummarySchema = z.object({
  userCount: z.number(),
  activeUserCount: z.number(),
  disabledUserCount: z.number(),
  adminCount: z.number(),
  superadminCount: z.number(),
  totalStorageBytes: z.number(),
  totalUpdateBytes: z.number(),
  totalSnapshotBytes: z.number(),
  totalOutlineCount: z.number(),
  totalDeletedOutlines: z.number(),
  totalSessionCount: z.number(),
  totalDeviceCount: z.number(),
  blobDiskBytes: z.number(),
  blobFileCount: z.number(),
  quotaBytes: z.number(),
  signupEnabled: z.boolean(),
  tombstoneDays: z.number(),
});
const AdminOverviewSchema = z.object({
  generatedAt: z.number(),
  server: AdminServerSummarySchema,
  users: z.array(AdminUserSummarySchema),
});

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

/** Resolve the signed-in account for a desktop device token (for account-scoped local data). */
export async function fetchCurrentUserWithToken(
  baseUrl: string,
  token: string,
): Promise<AuthUser | null> {
  const base = normalizeSyncUrl(baseUrl);
  if (!base) throw new Error("sync server URL is empty");
  const res = await defaultSyncHttp({
    method: "GET",
    url: `${base}/api/auth/me`,
    token,
  });
  const body = decodeJsonBytes(res.body);
  if (res.status === 401) return null;
  if (res.status < 200 || res.status >= 300) throw statusErrorFrom(res.status, body, "check session");
  return MeSchema.parse(body).user;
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

export function isAdminUser(user: AuthUser | null | undefined): boolean {
  return user?.role === "admin" || user?.role === "superadmin";
}

export function isSuperadminUser(user: AuthUser | null | undefined): boolean {
  return user?.role === "superadmin";
}

export async function fetchAdminOverview(baseUrl: string): Promise<AdminOverview> {
  const { res, body } = await request(baseUrl, "/api/admin/overview");
  if (!res.ok) throw statusError(res, body, "load admin insights");
  return AdminOverviewSchema.parse(body);
}

export async function updateAdminUserRole(
  baseUrl: string,
  userId: string,
  role: UserRole,
): Promise<void> {
  const { res, body } = await request(
    baseUrl,
    `/api/admin/users/${encodeURIComponent(userId)}/role`,
    { method: "PATCH", json: { role } },
  );
  if (!res.ok) throw statusError(res, body, "update user role");
}

export async function setAdminUserDisabled(
  baseUrl: string,
  userId: string,
  disabled: boolean,
): Promise<void> {
  const { res, body } = await request(
    baseUrl,
    `/api/admin/users/${encodeURIComponent(userId)}/${disabled ? "disable" : "enable"}`,
    { method: "POST" },
  );
  if (!res.ok) throw statusError(res, body, disabled ? "disable user" : "enable user");
}
