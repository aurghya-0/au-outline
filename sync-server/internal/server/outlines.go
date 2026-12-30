package server

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"
	"time"

	"au-outline-sync/internal/blobs"
	"au-outline-sync/internal/store"

	"github.com/jackc/pgx/v5"
)

type outlineJSON struct {
	ID        string `json:"id"`
	Role      string `json:"role"`
	OwnerID   string `json:"ownerId"`
	OwnerName string `json:"ownerName"`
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
		if len(seg) == 4 {
			if err := methodNotAllowed(r, http.MethodGet); err != nil {
				return err
			}
			return a.handleGetUpdateRange(w, r, actx, outlineID)
		}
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
	case "members":
		if len(seg) == 4 {
			switch r.Method {
			case http.MethodGet:
				return a.handleListMembers(w, r, actx, outlineID)
			case http.MethodPost:
				return a.handleAddMember(w, r, actx, outlineID)
			default:
				return httpErr(http.StatusMethodNotAllowed, "method not allowed")
			}
		}
		if len(seg) == 5 {
			targetID := seg[4]
			if !idRE.MatchString(targetID) {
				return httpErr(http.StatusBadRequest, "invalid user id")
			}
			switch r.Method {
			case http.MethodPatch:
				return a.handleUpdateMember(w, r, actx, outlineID, targetID)
			case http.MethodDelete:
				return a.handleRemoveMember(w, r, actx, outlineID, targetID)
			default:
				return httpErr(http.StatusMethodNotAllowed, "method not allowed")
			}
		}
		return httpErr(http.StatusNotFound, "not found")
	case "live-ticket":
		if len(seg) != 4 {
			return httpErr(http.StatusNotFound, "not found")
		}
		if err := methodNotAllowed(r, http.MethodPost); err != nil {
			return err
		}
		return a.handleLiveTicket(w, r, actx, outlineID)
	case "public-shares":
		if len(seg) == 4 {
			if err := methodNotAllowed(r, http.MethodGet); err != nil {
				return err
			}
			return a.handleListPublicShares(w, r, actx, outlineID)
		}
		if len(seg) == 5 {
			nodeID := seg[4]
			if !idRE.MatchString(nodeID) {
				return httpErr(http.StatusBadRequest, "invalid node id")
			}
			switch r.Method {
			case http.MethodPut:
				return a.handlePutPublicShare(w, r, actx, outlineID, nodeID)
			case http.MethodDelete:
				return a.handleDeletePublicShare(w, r, actx, outlineID, nodeID)
			default:
				return httpErr(http.StatusMethodNotAllowed, "method not allowed")
			}
		}
		return httpErr(http.StatusNotFound, "not found")
	default:
		return httpErr(http.StatusNotFound, "not found")
	}
}

func (a *App) handleListOutlines(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	rows, err := a.Store.Pool.Query(r.Context(), `SELECT o.id, m.role, o.owner_id, u.username, o.cursor, o.updated_at, o.deleted_at
		FROM outline_members m
		JOIN outlines o ON o.id = m.outline_id
		JOIN users u ON u.id = o.owner_id
		WHERE m.user_id = $1
		ORDER BY o.updated_at DESC, o.id ASC`, actx.UserID)
	if err != nil {
		return err
	}
	defer rows.Close()
	outlines := make([]outlineJSON, 0)
	for rows.Next() {
		var o outlineJSON
		var deleted sql.NullInt64
		if err := rows.Scan(&o.ID, &o.Role, &o.OwnerID, &o.OwnerName, &o.Cursor, &o.UpdatedAt, &deleted); err != nil {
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

// Note: once a blob temp file is moved into the content-addressed store, a tx
// commit error can still be ambiguous (e.g. client cancel after COMMIT reached
// Postgres). Never delete the blob on that path; the hourly orphan sweep removes
// truly unreferenced blobs safely.

func (a *App) outlineUsedBytes(ctx context.Context, q store.Querier, ownerID string) (int64, error) {
	var used int64
	err := q.QueryRow(ctx, `SELECT
		COALESCE((SELECT SUM(u.size) FROM outline_updates u JOIN outlines o ON o.id = u.outline_id WHERE o.owner_id = $1), 0) +
		COALESCE((SELECT SUM(s.size) FROM snapshots s JOIN outlines o ON o.id = s.outline_id WHERE o.owner_id = $1), 0) +
		COALESCE((SELECT SUM(p.size) FROM outline_public_shares p JOIN outlines o ON o.id = p.outline_id WHERE o.owner_id = $1), 0) +
		COALESCE((SELECT SUM(pu.size) FROM people_updates pu WHERE pu.user_id = $1), 0) +
		COALESCE((SELECT SUM(ps.size) FROM people_snapshots ps WHERE ps.user_id = $1), 0)`,
		ownerID).Scan(&used)
	return used, err
}

func (a *App) handlePutUpdate(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID, deviceID string, seq int64) error {
	sha, size, tmp, err := a.receiveUpload(r, a.Config.MaxUpdateBytes, "update frame")
	if err != nil {
		return err
	}
	defer a.Blobs.RemoveTemp(tmp)
	var result updateMeta
	err = a.Store.Tx(r.Context(), func(tx pgx.Tx) error {
		ctx := r.Context()
		now := time.Now().UnixMilli()
		var cursor int64
		var deletedAt sql.NullInt64
		err := tx.QueryRow(ctx, `SELECT cursor, deleted_at FROM outlines WHERE id = $1 FOR UPDATE`, outlineID).Scan(&cursor, &deletedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			tag, insertErr := tx.Exec(ctx, `INSERT INTO outlines (id, owner_id, cursor, created_at, updated_at)
				VALUES ($1, $2, 0, $3, $3) ON CONFLICT (id) DO NOTHING`, outlineID, actx.UserID, now)
			if insertErr != nil {
				return insertErr
			}
			if tag.RowsAffected() > 0 {
				if _, err := tx.Exec(ctx, `INSERT INTO outline_members (outline_id, user_id, role, created_at)
					VALUES ($1, $2, 'owner', $3) ON CONFLICT (outline_id, user_id) DO NOTHING`, outlineID, actx.UserID, now); err != nil {
					return err
				}
				cursor = 0
				deletedAt = sql.NullInt64{}
			} else {
				if err := tx.QueryRow(ctx, `SELECT cursor, deleted_at FROM outlines WHERE id = $1 FOR UPDATE`, outlineID).Scan(&cursor, &deletedAt); err != nil {
					return err
				}
			}
		} else if err != nil {
			return err
		}
		access, err := a.requireOutlineAccess(ctx, tx, actx.UserID, outlineID, memberRoleEditor)
		if err != nil {
			return err
		}
		if deletedAt.Valid {
			return httpErr(http.StatusGone, "outline deleted")
		}
		var exCursor, exSize int64
		var exSHA string
		err = tx.QueryRow(ctx, `SELECT cursor, sha256, size FROM outline_updates
			WHERE outline_id = $1 AND device_id = $2 AND client_seq = $3`,
			outlineID, deviceID, seq).Scan(&exCursor, &exSHA, &exSize)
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
			used, err := a.outlineUsedBytes(ctx, tx, access.OwnerID)
			if err != nil {
				return err
			}
			if used+size > a.Config.QuotaBytes {
				return httpErr(http.StatusRequestEntityTooLarge, "storage quota exceeded")
			}
		}
		newCursor := cursor + 1
		if _, err := tx.Exec(ctx, `INSERT INTO outline_updates
			(outline_id, cursor, device_id, client_seq, sha256, size, created_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7)`,
			outlineID, newCursor, deviceID, seq, sha, size, now); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE outlines SET cursor = $1, updated_at = $2 WHERE id = $3`,
			newCursor, now, outlineID); err != nil {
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
	a.waiters.notify(outlineID)
	a.liveNotifyUpdate(outlineID, result.Cursor, actx.UserID)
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
	if _, err := a.requireOutlineAccess(r.Context(), a.Store.Pool, actx.UserID, outlineID, memberRoleViewer); err != nil {
		return err
	}
	var latest int64
	if err := a.Store.Pool.QueryRow(r.Context(), `SELECT cursor FROM outlines WHERE id = $1`, outlineID).Scan(&latest); err != nil {
		return err
	}
	if since > latest {
		return httpErr(http.StatusConflict, "cursor ahead of server")
	}
	var snap *snapshotMeta
	var sCursor, sSize int64
	var sSHA string
	err = a.Store.Pool.QueryRow(r.Context(), `SELECT cursor, sha256, size FROM snapshots
		WHERE outline_id = $1`, outlineID).Scan(&sCursor, &sSHA, &sSize)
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
		WHERE outline_id = $1 AND cursor > $2
		ORDER BY cursor ASC LIMIT $3`, outlineID, baseCursor, limit)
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

const maxUpdateRangeCount = 200

func parseUpdateRange(r *http.Request) (from, to int64, err error) {
	q := r.URL.Query()
	from, err = parsePositive(q.Get("from"))
	if err != nil {
		return 0, 0, err
	}
	to, err = parsePositive(q.Get("to"))
	if err != nil {
		return 0, 0, err
	}
	if to < from || to-from+1 > maxUpdateRangeCount {
		return 0, 0, httpErr(http.StatusBadRequest, "update range must be contiguous and at most 200 updates")
	}
	return from, to, nil
}

func scanUpdateMetas(rows pgx.Rows) ([]updateMeta, error) {
	defer rows.Close()
	updates := make([]updateMeta, 0)
	for rows.Next() {
		var u updateMeta
		if err := rows.Scan(&u.Cursor, &u.SHA256, &u.Size); err != nil {
			return nil, err
		}
		updates = append(updates, u)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return updates, nil
}

// serveUpdateRange writes concatenated update frames for one contiguous cursor
// range so a new device can pull history in one request instead of one per update.
func (a *App) serveUpdateRange(w http.ResponseWriter, updates []updateMeta, from, to int64) error {
	if int64(len(updates)) != to-from+1 {
		return httpErr(http.StatusConflict, "updates no longer available; refresh changes")
	}
	for i := range updates {
		if updates[i].Cursor != from+int64(i) {
			return httpErr(http.StatusConflict, "updates no longer available; refresh changes")
		}
	}
	files := make([]*os.File, 0, len(updates))
	defer func() {
		for _, f := range files {
			_ = f.Close()
		}
	}()
	var total int64
	for _, u := range updates {
		f, err := a.Blobs.Open(u.SHA256)
		if errors.Is(err, blobs.ErrNotFound) {
			return httpErr(http.StatusConflict, "updates no longer available; refresh changes")
		}
		if err != nil {
			return err
		}
		files = append(files, f)
		total += u.Size
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.FormatInt(total, 10))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	buf := make([]byte, 64*1024)
	for _, f := range files {
		if _, err := io.CopyBuffer(w, f, buf); err != nil {
			return err
		}
	}
	return nil
}

func (a *App) handleGetUpdateRange(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID string) error {
	if _, err := a.requireOutlineAccess(r.Context(), a.Store.Pool, actx.UserID, outlineID, memberRoleViewer); err != nil {
		return err
	}
	from, to, err := parseUpdateRange(r)
	if err != nil {
		return err
	}
	rows, err := a.Store.Pool.Query(r.Context(), `SELECT cursor, sha256, size FROM outline_updates
		WHERE outline_id = $1 AND cursor BETWEEN $2 AND $3
		ORDER BY cursor ASC`, outlineID, from, to)
	if err != nil {
		return err
	}
	updates, err := scanUpdateMetas(rows)
	if err != nil {
		return err
	}
	return a.serveUpdateRange(w, updates, from, to)
}

func (a *App) handleGetUpdate(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID string, cursor int64) error {
	if _, err := a.requireOutlineAccess(r.Context(), a.Store.Pool, actx.UserID, outlineID, memberRoleViewer); err != nil {
		return err
	}
	var sha string
	var size int64
	err := a.Store.Pool.QueryRow(r.Context(), `SELECT sha256, size FROM outline_updates
		WHERE outline_id = $1 AND cursor = $2`, outlineID, cursor).Scan(&sha, &size)
	if errors.Is(err, pgx.ErrNoRows) {
		return httpErr(http.StatusNotFound, "update not found")
	}
	if err != nil {
		return err
	}
	return a.serveBlob(w, sha, size, nil)
}

func (a *App) handleGetSnapshot(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID string) error {
	if _, err := a.requireOutlineAccess(r.Context(), a.Store.Pool, actx.UserID, outlineID, memberRoleViewer); err != nil {
		return err
	}
	var sha string
	var size, cursor int64
	err := a.Store.Pool.QueryRow(r.Context(), `SELECT cursor, sha256, size FROM snapshots
		WHERE outline_id = $1`, outlineID).Scan(&cursor, &sha, &size)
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
		var cursor int64
		var deletedAt sql.NullInt64
		err := tx.QueryRow(ctx, `SELECT cursor, deleted_at FROM outlines WHERE id = $1 FOR UPDATE`, outlineID).Scan(&cursor, &deletedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpErr(http.StatusNotFound, "outline not found")
		}
		if err != nil {
			return err
		}
		access, err := a.requireOutlineAccess(ctx, tx, actx.UserID, outlineID, memberRoleEditor)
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
			WHERE outline_id = $1`, outlineID).Scan(&exCursor, &exSHA, &exSize)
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
			WHERE outline_id = $1 AND cursor <= $2`, outlineID, coversCursor); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO snapshots (outline_id, cursor, sha256, size, created_at)
			VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (outline_id) DO UPDATE SET
				cursor = EXCLUDED.cursor,
				sha256 = EXCLUDED.sha256,
				size = EXCLUDED.size,
				created_at = EXCLUDED.created_at`,
			outlineID, coversCursor, sha, size, now); err != nil {
			return err
		}
		if a.Config.QuotaBytes > 0 {
			used, err := a.outlineUsedBytes(ctx, tx, access.OwnerID)
			if err != nil {
				return err
			}
			if used > a.Config.QuotaBytes {
				return httpErr(http.StatusRequestEntityTooLarge, "storage quota exceeded")
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE outlines SET updated_at = $1 WHERE id = $2`, now, outlineID); err != nil {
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
	a.waiters.notify(outlineID)
	a.liveNotifyUpdate(outlineID, result.Cursor, actx.UserID)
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
		var ownerID string
		var deletedAt sql.NullInt64
		err := tx.QueryRow(r.Context(), `SELECT owner_id, deleted_at FROM outlines
			WHERE id = $1 FOR UPDATE`, outlineID).Scan(&ownerID, &deletedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			result = deleteResult{Deleted: false, DeletedAt: nil}
			return nil
		}
		if err != nil {
			return err
		}
		access, err := a.requireOutlineAccess(r.Context(), tx, actx.UserID, outlineID, memberRoleOwner)
		if err != nil {
			return err
		}
		if access.Role != memberRoleOwner {
			return httpErr(http.StatusForbidden, "only the owner can delete this outline")
		}
		if deletedAt.Valid {
			v := deletedAt.Int64
			result = deleteResult{Deleted: true, DeletedAt: &v}
			return nil
		}
		now := time.Now().UnixMilli()
		if _, err := tx.Exec(r.Context(), `UPDATE outlines
			SET deleted_at = $1, purge_after = $2, updated_at = $1
			WHERE id = $3`, now, now+a.Config.TombstoneRetention().Milliseconds(), outlineID); err != nil {
			return err
		}
		result = deleteResult{Deleted: true, DeletedAt: &now}
		return nil
	})
	if err != nil {
		return err
	}
	if result.Deleted {
		a.waiters.notify(outlineID)
		if a.live != nil {
			a.live.deleted(outlineID)
		}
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
	if _, err := a.outlineMembership(r.Context(), a.Store.Pool, actx.UserID, outlineID); err != nil {
		return err
	}
	deadline := time.Now().Add(time.Duration(timeoutMS) * time.Millisecond)
	wake, unsubscribe := a.waiters.subscribe(outlineID)
	defer unsubscribe()
	type waitResult struct {
		Cursor    int64  `json:"cursor"`
		DeletedAt *int64 `json:"deletedAt"`
		Changed   bool   `json:"changed"`
	}
	for {
		var cursor int64
		var deletedAt sql.NullInt64
		var memberRole sql.NullString
		err := a.Store.Pool.QueryRow(r.Context(), `SELECT o.cursor, o.deleted_at, m.role
			FROM outlines o LEFT JOIN outline_members m ON m.outline_id = o.id AND m.user_id = $2
			WHERE o.id = $1`, outlineID, actx.UserID).Scan(&cursor, &deletedAt, &memberRole)
		if r.Context().Err() != nil {
			w.WriteHeader(http.StatusNoContent)
			return nil
		}
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && !memberRole.Valid) {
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
