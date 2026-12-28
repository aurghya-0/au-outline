import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { scryptAsync } from "@noble/hashes/scrypt.js";
import type { Db, DbClient } from "./db";
import type { ServerConfig } from "./config";

const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_DKLEN = 32;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const USERNAME_RE = /^[A-Za-z0-9._-]{1,64}$/;

export interface PublicUser {
  id: string;
  username: string;
}

export interface UserRow extends Record<string, unknown> {
  id: string;
  username: string;
  password_hash: string;
  created_at: string | number;
  disabled_at: string | number | null;
}

export interface SessionRow extends Record<string, unknown> {
  token_hash: string;
  user_id: string;
  username: string;
  expires_at: string | number;
}

export interface DeviceRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  name: string;
  created_at: string | number;
  last_seen_at: string | number | null;
  revoked_at: string | number | null;
}

export interface PublicDevice {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
}

export interface AuthContext {
  kind: "session" | "device";
  userId: string;
  username: string;
  sessionTokenHash?: string;
  deviceId?: string;
}

export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

export function validateUsername(value: string): string {
  const normalized = normalizeUsername(value);
  if (!USERNAME_RE.test(normalized)) {
    throw new Error("username must be 1-64 letters, digits, dot, underscore or hyphen");
  }
  return normalized;
}

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export function randomToken(bytes = 32): string {
  return b64url(randomBytes(bytes));
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 8) throw new Error("password must be at least 8 characters");
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    dkLen: SCRYPT_DKLEN,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${b64url(salt)}$${b64url(derived)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) || N < 2 || r < 1 || p < 1) {
    return false;
  }
  let salt: Buffer;
  let expected: Buffer;
  try {
    salt = Buffer.from(parts[4]!, "base64url");
    expected = Buffer.from(parts[5]!, "base64url");
  } catch {
    return false;
  }
  if (expected.length !== SCRYPT_DKLEN) return false;
  const derived = await scryptAsync(password, salt, {
    N,
    r,
    p,
    dkLen: SCRYPT_DKLEN,
    maxmem: SCRYPT_MAXMEM,
  });
  return timingSafeEqual(Buffer.from(derived), expected);
}

export async function createUser(db: Db | DbClient, usernameInput: string, password: string): Promise<PublicUser> {
  const username = validateUsername(usernameInput);
  const passwordHash = await hashPassword(password);
  const id = `usr_${randomBytes(12).toString("hex")}`;
  const now = Date.now();
  try {
    await db.query(
      "INSERT INTO users (id, username, password_hash, created_at) VALUES ($1, $2, $3, $4)",
      [id, username, passwordHash, now],
    );
  } catch (error) {
    if (isUniqueViolation(error)) throw new Error(`username already exists: ${username}`);
    throw error;
  }
  return { id, username };
}

export async function setUserPassword(
  db: Db | DbClient,
  usernameInput: string,
  password: string,
): Promise<boolean> {
  const username = validateUsername(usernameInput);
  const passwordHash = await hashPassword(password);
  const res = await db.query(
    "UPDATE users SET password_hash = $1 WHERE username = $2",
    [passwordHash, username],
  );
  return res.rowCount > 0;
}

export async function disableUser(db: Db, usernameInput: string): Promise<boolean> {
  const username = validateUsername(usernameInput);
  const res = await db.query("UPDATE users SET disabled_at = $1 WHERE username = $2", [Date.now(), username]);
  return res.rowCount > 0;
}

export async function enableUser(db: Db, usernameInput: string): Promise<boolean> {
  const username = validateUsername(usernameInput);
  const res = await db.query("UPDATE users SET disabled_at = NULL WHERE username = $1", [username]);
  return res.rowCount > 0;
}

export async function findUserByUsername(
  db: Db | DbClient,
  usernameInput: string,
): Promise<UserRow | null> {
  const username = normalizeUsername(usernameInput);
  const res = await db.query<UserRow>(
    "SELECT id, username, password_hash, created_at, disabled_at FROM users WHERE username = $1",
    [username],
  );
  return res.rows[0] ?? null;
}

export async function listUsers(db: Db): Promise<PublicUser[]> {
  const res = await db.query<{ id: string; username: string }>(
    "SELECT id, username FROM users ORDER BY username",
  );
  return res.rows;
}

export async function createSession(
  client: DbClient,
  userId: string,
  ttlMs: number,
): Promise<{ token: string; expiresAt: number }> {
  const token = randomToken();
  const now = Date.now();
  const expiresAt = now + ttlMs;
  await client.query(
    "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ($1, $2, $3, $4)",
    [hashToken(token), userId, now, expiresAt],
  );
  return { token, expiresAt };
}

export async function authenticateSessionToken(
  db: Db | DbClient,
  token: string,
): Promise<AuthContext | null> {
  if (!token || token.length > 512) return null;
  const tokenHash = hashToken(token);
  const res = await db.query<SessionRow>(
    `SELECT s.token_hash, s.user_id, u.username, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > $2 AND u.disabled_at IS NULL`,
    [tokenHash, Date.now()],
  );
  const row = res.rows[0];
  if (!row) return null;
  return { kind: "session", userId: row.user_id, username: row.username, sessionTokenHash: tokenHash };
}

export async function deleteSession(db: Db | DbClient, token: string): Promise<void> {
  if (!token) return;
  await db.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
}

export async function createDevice(
  db: Db | DbClient,
  userId: string,
  nameInput: string,
): Promise<{ device: PublicDevice; token: string }> {
  const name = nameInput.trim().slice(0, 120) || "Device";
  const id = `dev_${randomBytes(8).toString("hex")}`;
  const token = `auo_${randomToken(32)}`;
  const now = Date.now();
  await db.query(
    `INSERT INTO devices (id, user_id, name, token_hash, created_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [id, userId, name, hashToken(token), now],
  );
  return {
    token,
    device: { id, name, createdAt: now, lastSeenAt: null, revokedAt: null },
  };
}

export async function authenticateDeviceToken(
  db: Db | DbClient,
  token: string,
): Promise<AuthContext | null> {
  if (!token || token.length > 512) return null;
  const res = await db.query<{
    id: string;
    user_id: string;
    username: string;
  }>(
    `SELECT d.id, d.user_id, u.username
     FROM devices d JOIN users u ON u.id = d.user_id
     WHERE d.token_hash = $1 AND d.revoked_at IS NULL AND u.disabled_at IS NULL`,
    [hashToken(token)],
  );
  const row = res.rows[0];
  if (!row) return null;
  await db.query("UPDATE devices SET last_seen_at = $1 WHERE id = $2", [Date.now(), row.id]);
  return { kind: "device", userId: row.user_id, username: row.username, deviceId: row.id };
}

export async function listDevices(db: Db | DbClient, userId: string): Promise<PublicDevice[]> {
  const res = await db.query<DeviceRow>(
    `SELECT id, user_id, name, created_at, last_seen_at, revoked_at
     FROM devices WHERE user_id = $1 ORDER BY created_at DESC`,
    [userId],
  );
  return res.rows.map(deviceFromRow);
}

export async function revokeDevice(
  db: Db | DbClient,
  userId: string,
  id: string,
): Promise<boolean> {
  const res = await db.query(
    "UPDATE devices SET revoked_at = $1 WHERE id = $2 AND user_id = $3 AND revoked_at IS NULL",
    [Date.now(), id, userId],
  );
  return res.rowCount > 0;
}

export async function revokeDeviceById(db: Db | DbClient, id: string): Promise<boolean> {
  const res = await db.query(
    "UPDATE devices SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL",
    [Date.now(), id],
  );
  return res.rowCount > 0;
}

export function deviceFromRow(row: DeviceRow): PublicDevice {
  return {
    id: row.id,
    name: row.name,
    createdAt: Number(row.created_at),
    lastSeenAt: row.last_seen_at === null ? null : Number(row.last_seen_at),
    revokedAt: row.revoked_at === null ? null : Number(row.revoked_at),
  };
}

export function authCookie(
  config: Pick<ServerConfig, "cookieName" | "sessionTtlMs">,
  token: string,
  secure: boolean,
): string {
  const maxAge = Math.floor(config.sessionTtlMs / 1000);
  return `${config.cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function clearAuthCookie(config: Pick<ServerConfig, "cookieName">, secure: boolean): string {
  return `${config.cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

export function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}
