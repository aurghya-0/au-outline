import type { D1DatabaseLike, D1PreparedStatementLike } from "./index";

type Row = Record<string, unknown>;

/** Minimal in-memory D1 stand-in covering the SQL used by the auth Worker. */
export class FakeD1 implements D1DatabaseLike {
  tokens = new Map<string, { user_id: string; label: string | null; created_at: number; expires_at: number | null; revoked_at: number | null }>();
  devices = new Map<string, { device_hash: string; user_code: string; created_at: number; expires_at: number; status: string; user_id: string | null; token: string | null }>();

  prepare(query: string): D1PreparedStatementLike {
    return new FakeStatement(this, query.replace(/\s+/g, " ").trim());
  }
}

class FakeStatement implements D1PreparedStatementLike {
  readonly #db: FakeD1;
  readonly #sql: string;
  #args: unknown[] = [];

  constructor(db: FakeD1, sql: string) {
    this.#db = db;
    this.#sql = sql;
  }

  bind(...values: unknown[]): D1PreparedStatementLike {
    this.#args = values;
    return this;
  }

  async first<T = Row>(): Promise<T | null> {
    const sql = this.#sql.toLowerCase();
    const args = this.#args;
    if (sql === "select user_id, revoked_at, expires_at from sync_tokens where token_hash = ?") {
      const row = this.#db.tokens.get(String(args[0]));
      return (row ? { ...row } : null) as T | null;
    }
    if (sql === "select device_hash, expires_at, status from auth_devices where user_code = ?") {
      const row = [...this.#db.devices.values()].find((d) => d.user_code === String(args[0]));
      return (row ? { device_hash: row.device_hash, expires_at: row.expires_at, status: row.status } : null) as T | null;
    }
    if (sql === "select expires_at, status, user_id, token from auth_devices where device_hash = ?") {
      const row = this.#db.devices.get(String(args[0]));
      return (row
        ? { expires_at: row.expires_at, status: row.status, user_id: row.user_id, token: row.token }
        : null) as T | null;
    }
    throw new Error(`FakeD1: unsupported query: ${this.#sql}`);
  }

  async run(): Promise<{ success: boolean }> {
    const sql = this.#sql.toLowerCase();
    const args = this.#args;
    if (sql === "insert into sync_tokens (token_hash, user_id, label, created_at, expires_at) values (?, ?, ?, ?, ?)") {
      const [hash, userId, label, createdAt, expiresAt] = args;
      this.#db.tokens.set(String(hash), {
        user_id: String(userId),
        label: typeof label === "string" ? label : null,
        created_at: Number(createdAt),
        expires_at: expiresAt === null ? null : Number(expiresAt),
        revoked_at: null,
      });
      return { success: true };
    }
    if (sql === "update sync_tokens set revoked_at = ? where token_hash = ?") {
      const [revokedAt, hash] = args;
      const row = this.#db.tokens.get(String(hash));
      if (row) row.revoked_at = Number(revokedAt);
      return { success: true };
    }
    if (sql === "insert into auth_devices (device_hash, user_code, created_at, expires_at, status) values (?, ?, ?, ?, 'pending')") {
      const [deviceHash, userCode, createdAt, expiresAt] = args;
      this.#db.devices.set(String(deviceHash), {
        device_hash: String(deviceHash),
        user_code: String(userCode),
        created_at: Number(createdAt),
        expires_at: Number(expiresAt),
        status: "pending",
        user_id: null,
        token: null,
      });
      return { success: true };
    }
    if (sql === "update auth_devices set status = ?, user_id = ?, token = ? where device_hash = ?") {
      const [status, userId, token, deviceHash] = args;
      const row = this.#db.devices.get(String(deviceHash));
      if (row) {
        row.status = String(status);
        row.user_id = typeof userId === "string" ? userId : null;
        row.token = typeof token === "string" ? token : null;
      }
      return { success: true };
    }
    if (sql === "delete from auth_devices where device_hash = ?") {
      this.#db.devices.delete(String(args[0]));
      return { success: true };
    }
    throw new Error(`FakeD1: unsupported statement: ${this.#sql}`);
  }

  async all<T = Row>(): Promise<{ results: T[] }> {
    return { results: [] };
  }
}
