package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Store wraps a pgx connection pool.
type Store struct {
	Pool *pgxpool.Pool
}

func Open(ctx context.Context, databaseURL string) (*Store, error) {
	if strings.TrimSpace(databaseURL) == "" {
		return nil, errors.New("DATABASE_URL is required")
	}
	cfg, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return nil, err
	}
	if cfg.MaxConns < 10 {
		cfg.MaxConns = 10
	}
	cfg.ConnConfig.ConnectTimeout = 10 * time.Second
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return &Store{Pool: pool}, nil
}

func (s *Store) Close() {
	if s != nil && s.Pool != nil {
		s.Pool.Close()
	}
}

func (s *Store) Ping(ctx context.Context) error {
	return s.Pool.Ping(ctx)
}

func (s *Store) Tx(ctx context.Context, fn func(pgx.Tx) error) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Querier is satisfied by both *pgxpool.Pool and pgx.Tx.
type Querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// IsUniqueViolation reports whether err is a Postgres unique constraint violation (23505).
func IsUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// Migration represents a numbered schema migration.
type Migration struct {
	Version int
	SQL     string
}

var Migrations = []Migration{
	{
		Version: 1,
		SQL: `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  disabled_at BIGINT
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at BIGINT NOT NULL,
  last_seen_at BIGINT,
  revoked_at BIGINT
);
CREATE INDEX IF NOT EXISTS devices_user_idx ON devices (user_id);
CREATE TABLE IF NOT EXISTS outlines (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  cursor BIGINT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  deleted_at BIGINT,
  purge_after BIGINT,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS outlines_user_updated_idx ON outlines (user_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS outline_updates (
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
CREATE TABLE IF NOT EXISTS snapshots (
  user_id TEXT NOT NULL,
  outline_id TEXT NOT NULL,
  cursor BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  size BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, outline_id),
  FOREIGN KEY (user_id, outline_id) REFERENCES outlines (user_id, id) ON DELETE CASCADE
);`,
	},
	{
		Version: 2,
		SQL: `
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS user_agent TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS ip TEXT;`,
	},
	{
		Version: 3,
		SQL: `
ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';`,
	},
	{
		Version: 4,
		SQL: `
ALTER TABLE outline_updates RENAME TO outline_updates_v3;
ALTER TABLE snapshots RENAME TO snapshots_v3;
ALTER TABLE outlines RENAME TO outlines_v3;
CREATE TABLE outlines (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cursor BIGINT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  deleted_at BIGINT,
  purge_after BIGINT
);
CREATE INDEX outlines_updated_idx ON outlines (updated_at DESC, id ASC);
CREATE INDEX outlines_owner_idx ON outlines (owner_id);
CREATE TABLE outline_members (
  outline_id TEXT NOT NULL REFERENCES outlines(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  created_at BIGINT NOT NULL,
  PRIMARY KEY (outline_id, user_id)
);
CREATE INDEX outline_members_user_idx ON outline_members (user_id, outline_id);
CREATE TABLE outline_updates (
  outline_id TEXT NOT NULL REFERENCES outlines(id) ON DELETE CASCADE,
  cursor BIGINT NOT NULL,
  device_id TEXT NOT NULL,
  client_seq BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  size BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (outline_id, cursor),
  UNIQUE (outline_id, device_id, client_seq)
);
CREATE TABLE snapshots (
  outline_id TEXT PRIMARY KEY REFERENCES outlines(id) ON DELETE CASCADE,
  cursor BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  size BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);
INSERT INTO outlines (id, owner_id, cursor, created_at, updated_at, deleted_at, purge_after)
SELECT DISTINCT ON (id) id, user_id, cursor, created_at, updated_at, deleted_at, purge_after
FROM outlines_v3 ORDER BY id, created_at ASC, user_id ASC;
INSERT INTO outline_members (outline_id, user_id, role, created_at)
SELECT id, owner_id, 'owner', created_at FROM outlines;
INSERT INTO outline_updates (outline_id, cursor, device_id, client_seq, sha256, size, created_at)
SELECT u.outline_id, u.cursor, u.device_id, u.client_seq, u.sha256, u.size, u.created_at
FROM outline_updates_v3 u JOIN outlines o ON o.id = u.outline_id AND o.owner_id = u.user_id;
INSERT INTO snapshots (outline_id, cursor, sha256, size, created_at)
SELECT s.outline_id, s.cursor, s.sha256, s.size, s.created_at
FROM snapshots_v3 s JOIN outlines o ON o.id = s.outline_id AND o.owner_id = s.user_id;
DROP TABLE outline_updates_v3;
DROP TABLE snapshots_v3;
DROP TABLE outlines_v3;`,
	},
	{
		Version: 5,
		SQL: `
CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at BIGINT NOT NULL,
  last_used_at BIGINT,
  revoked_at BIGINT
);
CREATE INDEX IF NOT EXISTS mcp_tokens_user_idx ON mcp_tokens (user_id);`,
	},
	{
		Version: 6,
		SQL: `
CREATE TABLE IF NOT EXISTS oauth_clients (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  secret_hash TEXT,
  redirect_uris TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  revoked_at BIGINT
);
CREATE INDEX IF NOT EXISTS oauth_clients_user_idx ON oauth_clients (user_id);
ALTER TABLE mcp_tokens ADD COLUMN IF NOT EXISTS expires_at BIGINT;
ALTER TABLE mcp_tokens ADD COLUMN IF NOT EXISTS oauth_client_id TEXT REFERENCES oauth_clients(id) ON DELETE CASCADE;
CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  used_at BIGINT,
  revoked_at BIGINT
);
CREATE INDEX IF NOT EXISTS oauth_refresh_user_idx ON oauth_refresh_tokens (user_id, client_id);`,
	},
	{
		Version: 7,
		SQL: `
CREATE TABLE IF NOT EXISTS outline_public_shares (
  token TEXT PRIMARY KEY,
  outline_id TEXT NOT NULL REFERENCES outlines(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL,
  size BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE (outline_id, node_id)
);
CREATE INDEX IF NOT EXISTS outline_public_shares_outline_idx ON outline_public_shares (outline_id);`,
	},
	{
		Version: 8,
		SQL: `
CREATE TABLE IF NOT EXISTS people_documents (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  cursor BIGINT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS people_updates (
  user_id TEXT NOT NULL REFERENCES people_documents(user_id) ON DELETE CASCADE,
  cursor BIGINT NOT NULL,
  device_id TEXT NOT NULL,
  client_seq BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  size BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, cursor),
  UNIQUE (user_id, device_id, client_seq)
);
CREATE TABLE IF NOT EXISTS people_snapshots (
  user_id TEXT PRIMARY KEY REFERENCES people_documents(user_id) ON DELETE CASCADE,
  cursor BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  size BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);`,
	},
}

const migrationLock = 8675309

// Migrate applies pending migrations inside one transaction guarded by an advisory lock.
func (s *Store) Migrate(ctx context.Context) ([]int, error) {
	applied := []int{}
	err := s.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", migrationLock); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at BIGINT NOT NULL
		)`); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, "SELECT version FROM schema_migrations ORDER BY version")
		if err != nil {
			return err
		}
		done := map[int]bool{}
		for rows.Next() {
			var version int
			if err := rows.Scan(&version); err != nil {
				rows.Close()
				return err
			}
			done[version] = true
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
		for _, m := range Migrations {
			if done[m.Version] {
				continue
			}
			for _, stmt := range splitSQL(m.SQL) {
				if _, err := tx.Exec(ctx, stmt); err != nil {
					return fmt.Errorf("migration %d failed: %w", m.Version, err)
				}
			}
			if _, err := tx.Exec(ctx, "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)", m.Version, time.Now().UnixMilli()); err != nil {
				return err
			}
			applied = append(applied, m.Version)
		}
		return nil
	})
	return applied, err
}

func splitSQL(sql string) []string {
	parts := strings.Split(sql, ";")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
