package server

import (
	"context"
	"errors"
	"net/http"
	"time"

	"au-outline-sync/internal/store"

	"github.com/jackc/pgx/v5"
)

const peopleWaitKeyPrefix = "people:"

type peopleDocJSON struct {
	ID        string `json:"id"`
	Cursor    int64  `json:"cursor"`
	CreatedAt int64  `json:"createdAt"`
	UpdatedAt int64  `json:"updatedAt"`
}

func peopleWaitKey(userID string) string {
	return peopleWaitKeyPrefix + userID
}

func ensurePeopleDoc(ctx context.Context, q store.Querier, userID string, now int64) error {
	_, err := q.Exec(ctx, `INSERT INTO people_documents (user_id, cursor, created_at, updated_at)
		VALUES ($1, 0, $2, $2) ON CONFLICT (user_id) DO NOTHING`, userID, now)
	return err
}

func lockPeopleDoc(ctx context.Context, tx pgx.Tx, userID string, now int64) (int64, error) {
	if err := ensurePeopleDoc(ctx, tx, userID, now); err != nil {
		return 0, err
	}
	var cursor int64
	if err := tx.QueryRow(ctx, `SELECT cursor FROM people_documents WHERE user_id = $1 FOR UPDATE`, userID).Scan(&cursor); err != nil {
		return 0, err
	}
	return cursor, nil
}

func (a *App) routePeople(w http.ResponseWriter, r *http.Request, seg []string, actx *authContext) error {
	if len(seg) < 3 {
		return httpErr(http.StatusNotFound, "not found")
	}
	switch seg[2] {
	case "ensure":
		if len(seg) != 3 {
			return httpErr(http.StatusNotFound, "not found")
		}
		if err := methodNotAllowed(r, http.MethodPost); err != nil {
			return err
		}
		return a.handleEnsurePeopleDoc(w, r, actx)
	case "changes":
		if len(seg) != 3 {
			return httpErr(http.StatusNotFound, "not found")
		}
		if err := methodNotAllowed(r, http.MethodGet); err != nil {
			return err
		}
		return a.handlePeopleChanges(w, r, actx)
	case "wait":
		if len(seg) != 3 {
			return httpErr(http.StatusNotFound, "not found")
		}
		if err := methodNotAllowed(r, http.MethodGet); err != nil {
			return err
		}
		return a.handlePeopleWait(w, r, actx)
	case "snapshot":
		if len(seg) != 3 {
			return httpErr(http.StatusNotFound, "not found")
		}
		switch r.Method {
		case http.MethodGet:
			return a.handleGetPeopleSnapshot(w, r, actx)
		case http.MethodPut:
			return a.handlePutPeopleSnapshot(w, r, actx)
		default:
			return httpErr(http.StatusMethodNotAllowed, "method not allowed")
		}
	case "updates":
		if len(seg) == 3 {
			if err := methodNotAllowed(r, http.MethodGet); err != nil {
				return err
			}
			return a.handleGetPeopleUpdateRange(w, r, actx)
		}
		if len(seg) == 4 {
			if err := methodNotAllowed(r, http.MethodGet); err != nil {
				return err
			}
			cursor, err := parsePositive(seg[3])
			if err != nil {
				return err
			}
			return a.handleGetPeopleUpdate(w, r, actx, cursor)
		}
		if len(seg) == 5 {
			if r.Method != http.MethodPut {
				return httpErr(http.StatusMethodNotAllowed, "method not allowed")
			}
			deviceID := seg[3]
			if !idRE.MatchString(deviceID) {
				return httpErr(http.StatusBadRequest, "invalid device id")
			}
			seq, err := parsePositive(seg[4])
			if err != nil {
				return err
			}
			return a.handlePutPeopleUpdate(w, r, actx, deviceID, seq)
		}
		return httpErr(http.StatusNotFound, "not found")
	default:
		return httpErr(http.StatusNotFound, "not found")
	}
}

func (a *App) handleEnsurePeopleDoc(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	now := time.Now().UnixMilli()
	if err := ensurePeopleDoc(r.Context(), a.Store.Pool, actx.UserID, now); err != nil {
		return err
	}
	var doc peopleDocJSON
	if err := a.Store.Pool.QueryRow(r.Context(), `SELECT cursor, created_at, updated_at
		FROM people_documents WHERE user_id = $1`, actx.UserID).Scan(&doc.Cursor, &doc.CreatedAt, &doc.UpdatedAt); err != nil {
		return err
	}
	doc.ID = "people"
	writeJSON(w, http.StatusOK, map[string]any{"people": doc})
	return nil
}

func (a *App) handlePutPeopleUpdate(w http.ResponseWriter, r *http.Request, actx *authContext, deviceID string, seq int64) error {
	sha, size, tmp, err := a.receiveUpload(r, a.Config.MaxUpdateBytes, "update frame")
	if err != nil {
		return err
	}
	defer a.Blobs.RemoveTemp(tmp)
	var result updateMeta
	err = a.Store.Tx(r.Context(), func(tx pgx.Tx) error {
		ctx := r.Context()
		now := time.Now().UnixMilli()
		cursor, err := lockPeopleDoc(ctx, tx, actx.UserID, now)
		if err != nil {
			return err
		}
		var exCursor, exSize int64
		var exSHA string
		err = tx.QueryRow(ctx, `SELECT cursor, sha256, size FROM people_updates
			WHERE user_id = $1 AND device_id = $2 AND client_seq = $3`,
			actx.UserID, deviceID, seq).Scan(&exCursor, &exSHA, &exSize)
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
			used, err := a.outlineUsedBytes(ctx, tx, actx.UserID)
			if err != nil {
				return err
			}
			if used+size > a.Config.QuotaBytes {
				return httpErr(http.StatusRequestEntityTooLarge, "storage quota exceeded")
			}
		}
		newCursor := cursor + 1
		if _, err := tx.Exec(ctx, `INSERT INTO people_updates
			(user_id, cursor, device_id, client_seq, sha256, size, created_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7)`,
			actx.UserID, newCursor, deviceID, seq, sha, size, now); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE people_documents SET cursor = $1, updated_at = $2 WHERE user_id = $3`,
			newCursor, now, actx.UserID); err != nil {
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
	a.waiters.notify(peopleWaitKey(actx.UserID))
	writeJSON(w, http.StatusOK, result)
	return nil
}

func (a *App) handlePeopleChanges(w http.ResponseWriter, r *http.Request, actx *authContext) error {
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
	err = a.Store.Pool.QueryRow(r.Context(), `SELECT cursor FROM people_documents WHERE user_id = $1`, actx.UserID).Scan(&latest)
	if errors.Is(err, pgx.ErrNoRows) {
		latest = 0
	} else if err != nil {
		return err
	}
	if since > latest {
		return httpErr(http.StatusConflict, "cursor ahead of server")
	}
	var snap *snapshotMeta
	var sCursor, sSize int64
	var sSHA string
	err = a.Store.Pool.QueryRow(r.Context(), `SELECT cursor, sha256, size FROM people_snapshots
		WHERE user_id = $1`, actx.UserID).Scan(&sCursor, &sSHA, &sSize)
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
	rows, err := a.Store.Pool.Query(r.Context(), `SELECT cursor, sha256, size FROM people_updates
		WHERE user_id = $1 AND cursor > $2
		ORDER BY cursor ASC LIMIT $3`, actx.UserID, baseCursor, limit)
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

func (a *App) handleGetPeopleUpdateRange(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	from, to, err := parseUpdateRange(r)
	if err != nil {
		return err
	}
	rows, err := a.Store.Pool.Query(r.Context(), `SELECT cursor, sha256, size FROM people_updates
		WHERE user_id = $1 AND cursor BETWEEN $2 AND $3
		ORDER BY cursor ASC`, actx.UserID, from, to)
	if err != nil {
		return err
	}
	updates, err := scanUpdateMetas(rows)
	if err != nil {
		return err
	}
	return a.serveUpdateRange(w, updates, from, to)
}

func (a *App) handleGetPeopleUpdate(w http.ResponseWriter, r *http.Request, actx *authContext, cursor int64) error {
	var sha string
	var size int64
	err := a.Store.Pool.QueryRow(r.Context(), `SELECT sha256, size FROM people_updates
		WHERE user_id = $1 AND cursor = $2`, actx.UserID, cursor).Scan(&sha, &size)
	if errors.Is(err, pgx.ErrNoRows) {
		return httpErr(http.StatusNotFound, "update not found")
	}
	if err != nil {
		return err
	}
	return a.serveBlob(w, sha, size, nil)
}

func (a *App) handleGetPeopleSnapshot(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	var sha string
	var size, cursor int64
	err := a.Store.Pool.QueryRow(r.Context(), `SELECT cursor, sha256, size FROM people_snapshots
		WHERE user_id = $1`, actx.UserID).Scan(&cursor, &sha, &size)
	if errors.Is(err, pgx.ErrNoRows) {
		return httpErr(http.StatusNotFound, "snapshot not found")
	}
	if err != nil {
		return err
	}
	return a.serveBlob(w, sha, size, &cursor)
}

func (a *App) handlePutPeopleSnapshot(w http.ResponseWriter, r *http.Request, actx *authContext) error {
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
		now := time.Now().UnixMilli()
		cursor, err := lockPeopleDoc(ctx, tx, actx.UserID, now)
		if err != nil {
			return err
		}
		if coversCursor > cursor {
			return httpErr(http.StatusBadRequest, "coversCursor exceeds server cursor")
		}
		var exCursor, exSize int64
		var exSHA string
		err = tx.QueryRow(ctx, `SELECT cursor, sha256, size FROM people_snapshots
			WHERE user_id = $1`, actx.UserID).Scan(&exCursor, &exSHA, &exSize)
		if err == nil {
			if exCursor >= coversCursor {
				result = snapshotMeta{Cursor: exCursor, SHA256: exSHA, Size: exSize}
				return nil
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM people_updates
			WHERE user_id = $1 AND cursor <= $2`, actx.UserID, coversCursor); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO people_snapshots (user_id, cursor, sha256, size, created_at)
			VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (user_id) DO UPDATE SET
				cursor = EXCLUDED.cursor,
				sha256 = EXCLUDED.sha256,
				size = EXCLUDED.size,
				created_at = EXCLUDED.created_at`,
			actx.UserID, coversCursor, sha, size, now); err != nil {
			return err
		}
		if a.Config.QuotaBytes > 0 {
			used, err := a.outlineUsedBytes(ctx, tx, actx.UserID)
			if err != nil {
				return err
			}
			if used > a.Config.QuotaBytes {
				return httpErr(http.StatusRequestEntityTooLarge, "storage quota exceeded")
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE people_documents SET updated_at = $1 WHERE user_id = $2`, now, actx.UserID); err != nil {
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
	a.waiters.notify(peopleWaitKey(actx.UserID))
	writeJSON(w, http.StatusOK, result)
	return nil
}

func (a *App) handlePeopleWait(w http.ResponseWriter, r *http.Request, actx *authContext) error {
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
	wake, unsubscribe := a.waiters.subscribe(peopleWaitKey(actx.UserID))
	defer unsubscribe()
	type waitResult struct {
		Cursor    int64  `json:"cursor"`
		DeletedAt *int64 `json:"deletedAt"`
		Changed   bool   `json:"changed"`
	}
	for {
		var cursor int64
		err := a.Store.Pool.QueryRow(r.Context(), `SELECT cursor FROM people_documents WHERE user_id = $1`, actx.UserID).Scan(&cursor)
		if errors.Is(err, pgx.ErrNoRows) {
			cursor = 0
		} else if err != nil {
			return err
		}
		if r.Context().Err() != nil {
			w.WriteHeader(http.StatusNoContent)
			return nil
		}
		changed := cursor > since
		if changed || !time.Now().Before(deadline) {
			writeJSON(w, http.StatusOK, waitResult{Cursor: cursor, DeletedAt: nil, Changed: changed})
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
