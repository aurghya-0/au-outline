package server

import (
	"context"
	"database/sql"
	"encoding/base64"
	"fmt"
	"log"
	"net/http"
	"time"

	"au-outline-sync/internal/auth"
)

type dumpOutline struct {
	ID        string `json:"id"`
	UserID    string `json:"userId"`
	Cursor    int64  `json:"cursor"`
	DeletedAt *int64 `json:"deletedAt"`
}

type dumpUpdate struct {
	OutlineID string `json:"outlineId"`
	Cursor    int64  `json:"cursor"`
	SHA256    string `json:"sha256"`
	Size      int64  `json:"size"`
}

type dumpSnapshot struct {
	OutlineID string `json:"outlineId"`
	Cursor    int64  `json:"cursor"`
	SHA256    string `json:"sha256"`
	Size      int64  `json:"size"`
}

func (a *App) serveTestRoute(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/__reset":
		if r.Method != http.MethodPost {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		if err := a.ResetTestState(r.Context()); err != nil {
			log.Printf("[sync-server] test reset failed: %v", err)
			writeError(w, http.StatusInternalServerError, "internal error")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	case "/__dump":
		if r.Method != http.MethodGet {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		dump, err := a.DumpTestState(r.Context())
		if err != nil {
			log.Printf("[sync-server] test dump failed: %v", err)
			writeError(w, http.StatusInternalServerError, "internal error")
			return
		}
		writeJSON(w, http.StatusOK, dump)
	}
}

// ResetTestState truncates all user data, clears blobs, resets limiters and seeds tester/test-password.
func (a *App) ResetTestState(ctx context.Context) error {
	if _, err := a.Store.Pool.Exec(ctx, "TRUNCATE users CASCADE"); err != nil {
		return err
	}
	if err := a.Blobs.Clear(); err != nil {
		return err
	}
	if a.live != nil {
		a.live.reset()
	}
	if a.mcp != nil {
		a.mcp.reset()
	}
	a.Limiter.Reset()
	return a.seedTestUser(ctx)
}

func (a *App) seedTestUser(ctx context.Context) error {
	hash, err := auth.HashPassword("test-password")
	if err != nil {
		return err
	}
	id, err := auth.RandomID("usr_", 12)
	if err != nil {
		return err
	}
	_, err = a.Store.Pool.Exec(ctx,
		"INSERT INTO users (id, username, role, password_hash, created_at) VALUES ($1, $2, $3, $4, $5)",
		id, "tester", auth.RoleSuperadmin, hash, time.Now().UnixMilli())
	return err
}

// DumpTestState returns metadata and base64 blob contents for E2E assertions.
func (a *App) DumpTestState(ctx context.Context) (map[string]any, error) {
	outlines := make([]dumpOutline, 0)
	rows, err := a.Store.Pool.Query(ctx, `SELECT id, owner_id, cursor, deleted_at FROM outlines
		ORDER BY owner_id, id`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var o dumpOutline
		var deleted sql.NullInt64
		if err := rows.Scan(&o.ID, &o.UserID, &o.Cursor, &deleted); err != nil {
			rows.Close()
			return nil, err
		}
		o.DeletedAt = nullInt64Ptr(deleted)
		outlines = append(outlines, o)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	updates := make([]dumpUpdate, 0)
	shas := map[string]bool{}
	rows, err = a.Store.Pool.Query(ctx, `SELECT outline_id, cursor, sha256, size FROM outline_updates
		ORDER BY outline_id, cursor`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var u dumpUpdate
		if err := rows.Scan(&u.OutlineID, &u.Cursor, &u.SHA256, &u.Size); err != nil {
			rows.Close()
			return nil, err
		}
		shas[u.SHA256] = true
		updates = append(updates, u)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	snapshots := make([]dumpSnapshot, 0)
	rows, err = a.Store.Pool.Query(ctx, `SELECT outline_id, cursor, sha256, size FROM snapshots
		ORDER BY outline_id`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var s dumpSnapshot
		if err := rows.Scan(&s.OutlineID, &s.Cursor, &s.SHA256, &s.Size); err != nil {
			rows.Close()
			return nil, err
		}
		shas[s.SHA256] = true
		snapshots = append(snapshots, s)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	blobData := make(map[string]string, len(shas))
	for sha := range shas {
		bytes, err := a.Blobs.Read(sha)
		if err != nil {
			return nil, fmt.Errorf("reading blob %s: %w", sha, err)
		}
		blobData[sha] = base64.StdEncoding.EncodeToString(bytes)
	}
	return map[string]any{
		"outlines":  outlines,
		"updates":   updates,
		"snapshots": snapshots,
		"blobs":     blobData,
	}, nil
}
