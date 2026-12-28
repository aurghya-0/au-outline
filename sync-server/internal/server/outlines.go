package server

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"au-outline-sync/internal/blobs"

	"github.com/jackc/pgx/v5"
)

type outlineJSON struct {
	ID        string `json:"id"`
	Cursor    int64  `json:"cursor"`
	UpdatedAt int64  `json:"updatedAt"`
	DeletedAt *int64 `json:"deletedAt"`
}

type updateMeta struct {
	Cursor int64  `json:"cursor"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

type snapshotMeta struct {
	Cursor int64  `json:"cursor"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

func (a *App) routeOutlines(w http.ResponseWriter, r *http.Request, seg []string, actx *authContext) error {
	if len(seg) == 2 {
		if err := methodNotAllowed(r, http.MethodGet); err != nil {
			return err
		}
		return a.handleListOutlines(w, r, actx)
	}
	outlineID := seg[2]
	if !idRE.MatchString(outlineID) {
		return httpErr(http.StatusBadRequest, "invalid outline id")
	}
	if len(seg) == 3 {
		if r.Method != http.MethodDelete {
			return httpErr(http.StatusMethodNotAllowed, "method not allowed")
		}
		return a.handleDeleteOutline(w, r, actx, outlineID)
	}
	action := seg[3]
	switch action {
	case "changes":
		if len(seg) != 4 {
			return httpErr(http.StatusNotFound, "not found")
		}
		if err := methodNotAllowed(r, http.MethodGet); err != nil {
			return err
		}
		return a.handleChanges(w, r, actx, outlineID)
	case "snapshot":
		if len(seg) != 4 {
			return httpErr(http.StatusNotFound, "not found")
		}
		switch r.Method {
		case http.MethodGet:
			return a.handleGetSnapshot(w, r, actx, outlineID)
		case http.MethodPut:
			return a.handlePutSnapshot(w, r, actx, outlineID)
		default:
			return httpErr(http.StatusMethodNotAllowed, "method not allowed")
		}
	case "wait":
		if len(seg) != 4 {
			return httpErr(http.StatusNotFound, "not found")
		}
		if err := methodNotAllowed(r, http.MethodGet); err != nil {
			return err
		}
		return a.handleWait(w, r, actx, outlineID)
	case "updates":
		if len(seg) == 5 {
			if err := methodNotAllowed(r, http.MethodGet); err != nil {
				return err
			}
			cursor, err := parsePositive(seg[4])
			if err != nil {
				return err
			}
			return a.handleGetUpdate(w, r, actx, outlineID, cursor)
		}
		if len(seg) == 6 {
			if r.Method != http.MethodPut {
				return httpErr(http.StatusMethodNotAllowed, "method not allowed")
			}
			deviceID := seg[4]
			if !idRE.MatchString(deviceID) {
				return httpErr(http.StatusBadRequest, "invalid device id")
			}
			seq, err := parsePositive(seg[5])
			if err != nil {
				return err
			}
			return a.handlePutUpdate(w, r, actx, outlineID, deviceID, seq)
		}
		return httpErr(http.StatusNotFound, "not found")
	default:
		return httpErr(http.StatusNotFound, "not found")
	}
}

func (a *App) handleListOutlines(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	rows, err := a.Store.Pool.Query(r.Context(), `SELECT id, cursor, updated_at, deleted_at FROM outlines
		WHERE user_id = $1 ORDER BY updated_at DESC, id ASC`, actx.UserID)
	if err != nil {
		return err
	}
	defer rows.Close()
	outlines := make([]outlineJSON, 0)
	for rows.Next() {
		var o outlineJSON
		var deleted sql.NullInt64
		if err := rows.Scan(&o.ID, &o.Cursor, &o.UpdatedAt, &deleted); err != nil {
			return err
		}
		o.DeletedAt = nullInt64Ptr(deleted)
		outlines = append(outlines, o)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"outlines": outlines})
	return nil
}

func (a *App) receiveUpload(r *http.Request, maxBytes int64, label string) (sha string, size int64, tmp string, err error) {
	if r.ContentLength > maxBytes {
		return "", 0, "", httpErr(http.StatusRequestEntityTooLarge, label+" is too large")
	}
	sha, size, tmp, err = a.Blobs.WriteTemp(r.Body, maxBytes)
	if err != nil {
		if errors.Is(err, blobs.ErrTooLarge) {
			return "", 0, "", httpErr(http.StatusRequestEntityTooLarge, label+" is too large")
		}
		return "", 0, "", err
	}
	if size == 0 {
		a.Blobs.RemoveTemp(tmp)
		return "", 0, "", httpErr(http.StatusBadRequest, label+" is empty")
	}
	return sha, size, tmp, nil
}

func lockUserRow(ctx context.Context, tx pgx.Tx, userID string) error {
	var id string
	err := tx.QueryRow(ctx, "SELECT id FROM users WHERE id = $1 FOR UPDATE", userID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return httpErr(http.StatusUnauthorized, "authentication required")
	}
	return err
}

// Note: once a blob temp file is moved into the content-addressed store, a tx
// commit error can still be ambiguous (e.g. client cancel after COMMIT reached
// Postgres). Never delete the blob on that path; the hourly orphan sweep removes
// truly unreferenced blobs safely.

func (a *App) handlePutUpdate(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID, deviceID string, seq int64) error {
	sha, size, tmp, err := a.receiveUpload(r, a.Config.MaxUpdateBytes, "update frame")
	if err != nil {
		return err
	}
	defer a.Blobs.RemoveTemp(tmp)
	var result updateMeta
	err = a.Store.Tx(r.Context(), func(tx pgx.Tx) error {
		ctx := r.Context()
		if err := lockUserRow(ctx, tx, actx.UserID); err != nil {
			return err
		}
		now := time.Now().UnixMilli()
		if _, err := tx.Exec(ctx, `INSERT INTO outlines (user_id, id, cursor, created_at, updated_at)
			VALUES ($1, $2, 0, $3, $3) ON CONFLICT (user_id, id) DO NOTHING`,
			actx.UserID, outlineID, now); err != nil {
			return err
		}
		var cursor int64
		var deletedAt sql.NullInt64
		if err := tx.QueryRow(ctx, `SELECT cursor, deleted_at FROM outlines
			WHERE user_id = $1 AND id = $2 FOR UPDATE`, actx.UserID, outlineID).Scan(&cursor, &deletedAt); err != nil {
			return err
		}
		if deletedAt.Valid {
			return httpErr(http.StatusGone, "outline deleted")
		}
		var exCursor, exSize int64
		var exSHA string
		err := tx.QueryRow(ctx, `SELECT cursor, sha256, size FROM outline_updates
			WHERE user_id = $1 AND outline_id = $2 AND device_id = $3 AND client_seq = $4`,
			actx.UserID, outlineID, deviceID, seq).Scan(&exCursor, &exSHA, &exSize)
		if err == nil {
			if exSHA != sha {
				return httpErr(http.StatusConflict, "sequence conflict")
			}
			result = updateMeta{Cursor: exCursor, SHA256: exSHA, Size: exSize}
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if a.Config.QuotaBytes > 0 {
			var used int64
			if err := tx.QueryRow(ctx, `SELECT
				COALESCE((SELECT SUM(size) FROM outline_updates WHERE user_id = $1), 0) +
				COALESCE((SELECT SUM(size) FROM snapshots WHERE user_id = $1), 0)`, actx.UserID).Scan(&used); err != nil {
				return err
			}
			if used+size > a.Config.QuotaBytes {
				return httpErr(http.StatusRequestEntityTooLarge, "storage quota exceeded")
			}
		}
		newCursor := cursor + 1
		if _, err := tx.Exec(ctx, `INSERT INTO outline_updates
			(user_id, outline_id, cursor, device_id, client_seq, sha256, size, created_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
			actx.UserID, outlineID, newCursor, deviceID, seq, sha, size, now); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE outlines SET cursor = $1, updated_at = $2
			WHERE user_id = $3 AND id = $4`, newCursor, now, actx.UserID, outlineID); err != nil {
			return err
		}
		if err := a.Blobs.CommitTemp(tmp, sha); err != nil {
			return err
		}
		result = updateMeta{Cursor: newCursor, SHA256: sha, Size: size}
		return nil
	})
	if err != nil {
		return err
	}
	a.waiters.notify(actx.UserID, outlineID)
	writeJSON(w, http.StatusOK, result)
	return nil
}

func (a *App) handleChanges(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID string) error {
	q := r.URL.Query()
	since, err := parseNonNegative(q.Get("since"), 0)
	if err != nil {
		return err
	}
	limit, err := parseNonNegative(q.Get("limit"), 200)
	if err != nil {
		return err
	}
	if limit < 1 {
		limit = 1
	}
	if limit > 1000 {
		limit = 1000
	}
	var latest int64
	var deleted sql.NullInt64
	err = a.Store.Pool.QueryRow(r.Context(), `SELECT cursor, deleted_at FROM outlines
		WHERE user_id = $1 AND id = $2`, actx.UserID, outlineID).Scan(&latest, &deleted)
	if errors.Is(err, pgx.ErrNoRows) {
		return httpErr(http.StatusNotFound, "outline not found")
	}
	if err != nil {
		return err
	}
	if deleted.Valid {
		return httpErr(http.StatusGone, "outline deleted")
	}
	if since > latest {
		return httpErr(http.StatusConflict, "cursor ahead of server")
	}
	var snap *snapshotMeta
	var sCursor, sSize int64
	var sSHA string
	err = a.Store.Pool.QueryRow(r.Context(), `SELECT cursor, sha256, size FROM snapshots
		WHERE user_id = $1 AND outline_id = $2`, actx.UserID, outlineID).Scan(&sCursor, &sSHA, &sSize)
	if err == nil {
		snap = &snapshotMeta{Cursor: sCursor, SHA256: sSHA, Size: sSize}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	includeSnap := snap != nil && snap.Cursor > since
	baseCursor := since
	var outSnap *snapshotMeta
	if includeSnap {
		baseCursor = snap.Cursor
		outSnap = snap
	}
	rows, err := a.Store.Pool.Query(r.Context(), `SELECT cursor, sha256, size FROM outline_updates
		WHERE user_id = $1 AND outline_id = $2 AND cursor > $3
		ORDER BY cursor ASC LIMIT $4`, actx.UserID, outlineID, baseCursor, limit)
	if err != nil {
		return err
	}
	defer rows.Close()
	updates := make([]updateMeta, 0)
	for rows.Next() {
		var u updateMeta
		if err := rows.Scan(&u.Cursor, &u.SHA256, &u.Size); err != nil {
			return err
		}
		updates = append(updates, u)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	nextCursor := baseCursor
	if len(updates) > 0 {
		nextCursor = updates[len(updates)-1].Cursor
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"cursor":     latest,
		"snapshot":   outSnap,
		"updates":    updates,
		"nextCursor": nextCursor,
	})
	return nil
}

func (a *App) serveBlob(w http.ResponseWriter, sha string, size int64, snapshotCursor *int64) error {
	f, err := a.Blobs.Open(sha)
	if err != nil {
		if errors.Is(err, blobs.ErrNotFound) {
			return httpErr(http.StatusInternalServerError, "blob missing")
		}
		return err
	}
	defer f.Close()
	h := w.Header()
	h.Set("Content-Type", "application/octet-stream")
	h.Set("ETag", `"`+sha+`"`)
	h.Set("X-Content-Sha256", sha)
	h.Set("Cache-Control", "private, immutable")
	h.Set("Content-Length", strconv.FormatInt(size, 10))
	if snapshotCursor != nil {
		h.Set("X-Snapshot-Cursor", strconv.FormatInt(*snapshotCursor, 10))
	}
	w.WriteHeader(http.StatusOK)
	buf := make([]byte, 64*1024)
	_, _ = io.CopyBuffer(w, f, buf)
	return nil
}

func (a *App) handleGetUpdate(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID string, cursor int64) error {
	var sha string
	var size int64
	err := a.Store.Pool.QueryRow(r.Context(), `SELECT sha256, size FROM outline_updates
		WHERE user_id = $1 AND outline_id = $2 AND cursor = $3`, actx.UserID, outlineID, cursor).Scan(&sha, &size)
	if errors.Is(err, pgx.ErrNoRows) {
		return httpErr(http.StatusNotFound, "update not found")
	}
	if err != nil {
		return err
	}
	return a.serveBlob(w, sha, size, nil)
}

func (a *App) handleGetSnapshot(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID string) error {
	var sha string
	var size, cursor int64
	err := a.Store.Pool.QueryRow(r.Context(), `SELECT cursor, sha256, size FROM snapshots
		WHERE user_id = $1 AND outline_id = $2`, actx.UserID, outlineID).Scan(&cursor, &sha, &size)
	if errors.Is(err, pgx.ErrNoRows) {
		return httpErr(http.StatusNotFound, "snapshot not found")
	}
	if err != nil {
		return err
	}
	return a.serveBlob(w, sha, size, &cursor)
}

func (a *App) handlePutSnapshot(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID string) error {
	q := r.URL.Query()
	if !q.Has("coversCursor") {
		return httpErr(http.StatusBadRequest, "coversCursor is required")
	}
	coversCursor, err := parseNonNegative(q.Get("coversCursor"), 0)
	if err != nil {
		return err
	}
	sha, size, tmp, err := a.receiveUpload(r, a.Config.MaxSnapshotBytes, "snapshot")
	if err != nil {
		return err
	}
	defer a.Blobs.RemoveTemp(tmp)
	var result snapshotMeta
	err = a.Store.Tx(r.Context(), func(tx pgx.Tx) error {
		ctx := r.Context()
		if err := lockUserRow(ctx, tx, actx.UserID); err != nil {
			return err
		}
		var cursor int64
		var deletedAt sql.NullInt64
		err := tx.QueryRow(ctx, `SELECT cursor, deleted_at FROM outlines
			WHERE user_id = $1 AND id = $2 FOR UPDATE`, actx.UserID, outlineID).Scan(&cursor, &deletedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpErr(http.StatusNotFound, "outline not found")
		}
		if err != nil {
			return err
		}
		if deletedAt.Valid {
			return httpErr(http.StatusGone, "outline deleted")
		}
		if coversCursor > cursor {
			return httpErr(http.StatusBadRequest, "coversCursor exceeds server cursor")
		}
		var exCursor, exSize int64
		var exSHA string
		err = tx.QueryRow(ctx, `SELECT cursor, sha256, size FROM snapshots
			WHERE user_id = $1 AND outline_id = $2`, actx.UserID, outlineID).Scan(&exCursor, &exSHA, &exSize)
		if err == nil {
			if exCursor >= coversCursor {
				result = snapshotMeta{Cursor: exCursor, SHA256: exSHA, Size: exSize}
				return nil
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		now := time.Now().UnixMilli()
		if _, err := tx.Exec(ctx, `DELETE FROM outline_updates
			WHERE user_id = $1 AND outline_id = $2 AND cursor <= $3`, actx.UserID, outlineID, coversCursor); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO snapshots (user_id, outline_id, cursor, sha256, size, created_at)
			VALUES ($1, $2, $3, $4, $5, $6)
			ON CONFLICT (user_id, outline_id) DO UPDATE SET
				cursor = EXCLUDED.cursor,
				sha256 = EXCLUDED.sha256,
				size = EXCLUDED.size,
				created_at = EXCLUDED.created_at`,
			actx.UserID, outlineID, coversCursor, sha, size, now); err != nil {
			return err
		}
		if a.Config.QuotaBytes > 0 {
			var used int64
			if err := tx.QueryRow(ctx, `SELECT
				COALESCE((SELECT SUM(size) FROM outline_updates WHERE user_id = $1), 0) +
				COALESCE((SELECT SUM(size) FROM snapshots WHERE user_id = $1), 0)`, actx.UserID).Scan(&used); err != nil {
				return err
			}
			if used > a.Config.QuotaBytes {
				return httpErr(http.StatusRequestEntityTooLarge, "storage quota exceeded")
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE outlines SET updated_at = $1
			WHERE user_id = $2 AND id = $3`, now, actx.UserID, outlineID); err != nil {
			return err
		}
		if err := a.Blobs.CommitTemp(tmp, sha); err != nil {
			return err
		}
		result = snapshotMeta{Cursor: coversCursor, SHA256: sha, Size: size}
		return nil
	})
	if err != nil {
		return err
	}
	a.waiters.notify(actx.UserID, outlineID)
	writeJSON(w, http.StatusOK, result)
	return nil
}

func (a *App) handleDeleteOutline(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID string) error {
	type deleteResult struct {
		Deleted   bool   `json:"deleted"`
		DeletedAt *int64 `json:"deletedAt"`
	}
	var result deleteResult
	err := a.Store.Tx(r.Context(), func(tx pgx.Tx) error {
		var deletedAt sql.NullInt64
		err := tx.QueryRow(r.Context(), `SELECT deleted_at FROM outlines
			WHERE user_id = $1 AND id = $2 FOR UPDATE`, actx.UserID, outlineID).Scan(&deletedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			result = deleteResult{Deleted: false, DeletedAt: nil}
			return nil
		}
		if err != nil {
			return err
		}
		if deletedAt.Valid {
			v := deletedAt.Int64
			result = deleteResult{Deleted: true, DeletedAt: &v}
			return nil
		}
		now := time.Now().UnixMilli()
		if _, err := tx.Exec(r.Context(), `UPDATE outlines
			SET deleted_at = $1, purge_after = $2, updated_at = $1
			WHERE user_id = $3 AND id = $4`,
			now, now+a.Config.TombstoneRetention().Milliseconds(), actx.UserID, outlineID); err != nil {
			return err
		}
		result = deleteResult{Deleted: true, DeletedAt: &now}
		return nil
	})
	if err != nil {
		return err
	}
	if result.Deleted {
		a.waiters.notify(actx.UserID, outlineID)
	}
	writeJSON(w, http.StatusOK, result)
	return nil
}

func (a *App) handleWait(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID string) error {
	q := r.URL.Query()
	since, err := parseNonNegative(q.Get("since"), 0)
	if err != nil {
		return err
	}
	timeoutMS, err := parseNonNegative(q.Get("timeout"), 25000)
	if err != nil {
		return err
	}
	if timeoutMS > 30000 {
		timeoutMS = 30000
	}
	deadline := time.Now().Add(time.Duration(timeoutMS) * time.Millisecond)
	wake, unsubscribe := a.waiters.subscribe(actx.UserID, outlineID)
	defer unsubscribe()
	type waitResult struct {
		Cursor    int64  `json:"cursor"`
		DeletedAt *int64 `json:"deletedAt"`
		Changed   bool   `json:"changed"`
	}
	for {
		var cursor int64
		var deletedAt sql.NullInt64
		err := a.Store.Pool.QueryRow(r.Context(), `SELECT cursor, deleted_at FROM outlines
			WHERE user_id = $1 AND id = $2`, actx.UserID, outlineID).Scan(&cursor, &deletedAt)
		if r.Context().Err() != nil {
			w.WriteHeader(http.StatusNoContent)
			return nil
		}
		if errors.Is(err, pgx.ErrNoRows) {
			return httpErr(http.StatusNotFound, "outline not found")
		}
		if err != nil {
			return err
		}
		delPtr := nullInt64Ptr(deletedAt)
		changed := cursor > since || delPtr != nil
		if changed || !time.Now().Before(deadline) {
			writeJSON(w, http.StatusOK, waitResult{Cursor: cursor, DeletedAt: delPtr, Changed: changed})
			return nil
		}
		wait := time.Until(deadline)
		if wait > 500*time.Millisecond {
			wait = 500 * time.Millisecond
		}
		timer := time.NewTimer(wait)
		select {
		case <-r.Context().Done():
			timer.Stop()
			w.WriteHeader(http.StatusNoContent)
			return nil
		case <-wake:
			timer.Stop()
		case <-timer.C:
		}
	}
}
