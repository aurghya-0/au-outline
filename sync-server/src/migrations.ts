import type { Db, DbClient } from "./db";

export interface Migration {
  version: number;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at BIGINT NOT NULL,
        disabled_at BIGINT
      );

      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at BIGINT NOT NULL,
        expires_at BIGINT NOT NULL
      );
      CREATE INDEX sessions_user_idx ON sessions (user_id);

      CREATE TABLE devices (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at BIGINT NOT NULL,
        last_seen_at BIGINT,
        revoked_at BIGINT
      );
      CREATE INDEX devices_user_idx ON devices (user_id);

      CREATE TABLE outlines (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        cursor BIGINT NOT NULL DEFAULT 0,
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL,
        deleted_at BIGINT,
        purge_after BIGINT,
        PRIMARY KEY (user_id, id)
      );
      CREATE INDEX outlines_user_updated_idx ON outlines (user_id, updated_at DESC);

      CREATE TABLE outline_updates (
        user_id TEXT NOT NULL,
        outline_id TEXT NOT NULL,
        cursor BIGINT NOT NULL,
        device_id TEXT NOT NULL,
        client_seq BIGINT NOT NULL,
        sha256 TEXT NOT NULL,
        size BIGINT NOT NULL,
        created_at BIGINT NOT NULL,
        PRIMARY KEY (user_id, outline_id, cursor),
        UNIQUE (user_id, outline_id, device_id, client_seq),
        FOREIGN KEY (user_id, outline_id) REFERENCES outlines (user_id, id) ON DELETE CASCADE
      );

      CREATE TABLE snapshots (
        user_id TEXT NOT NULL,
        outline_id TEXT NOT NULL,
        cursor BIGINT NOT NULL,
        sha256 TEXT NOT NULL,
        size BIGINT NOT NULL,
        created_at BIGINT NOT NULL,
        PRIMARY KEY (user_id, outline_id),
        FOREIGN KEY (user_id, outline_id) REFERENCES outlines (user_id, id) ON DELETE CASCADE
      );
    `,
  },
];

const MIGRATION_LOCK = 8675309;

export async function migrate(db: Db): Promise<number[]> {
  const applied: number[] = [];
  await db.tx(async (client: DbClient) => {
    await client.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at BIGINT NOT NULL
      )
    `);
    const existing = await client.query<{ version: number }>(
      "SELECT version FROM schema_migrations ORDER BY version",
    );
    const done = new Set(existing.rows.map((row) => Number(row.version)));
    for (const migration of MIGRATIONS) {
      if (done.has(migration.version)) continue;
      for (const statement of migration.sql.split(";").map((part) => part.trim()).filter(Boolean)) {
        await client.query(statement);
      }
      await client.query("INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)", [
        migration.version,
        Date.now(),
      ]);
      applied.push(migration.version);
    }
  });
  return applied;
}
