package server

import (
	"database/sql"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"time"

	"au-outline-sync/internal/auth"
	"au-outline-sync/internal/store"

	"github.com/jackc/pgx/v5"
)

var publicShareTokenRE = regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`)

type publicShareJSON struct {
	NodeID    string `json:"nodeId"`
	Token     string `json:"token"`
	UpdatedAt int64  `json:"updatedAt"`
}

func (a *App) routePublic(w http.ResponseWriter, r *http.Request, seg []string) error {
	if len(seg) != 4 || seg[2] != "shares" {
		return httpErr(http.StatusNotFound, "not found")
	}
	if err := methodNotAllowed(r, http.MethodGet); err != nil {
		return err
	}
	token := seg[3]
	if !publicShareTokenRE.MatchString(token) {
		return httpErr(http.StatusNotFound, "share not found")
	}
	return a.handleGetPublicShare(w, r, token)
}

func (a *App) handleListPublicShares(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID string) error {
	access, err := a.requireOutlineAccess(r.Context(), a.Store.Pool, actx.UserID, outlineID, memberRoleOwner)
	if err != nil {
		return err
	}
	if access.Deleted {
		return httpErr(http.StatusGone, "outline deleted")
	}
	rows, err := a.Store.Pool.Query(r.Context(), `SELECT node_id, token, updated_at
		FROM outline_public_shares WHERE outline_id = $1 ORDER BY updated_at DESC, node_id ASC`, outlineID)
	if err != nil {
		return err
	}
	defer rows.Close()
	shares := make([]publicShareJSON, 0)
	for rows.Next() {
		var share publicShareJSON
		if err := rows.Scan(&share.NodeID, &share.Token, &share.UpdatedAt); err != nil {
			return err
		}
		shares = append(shares, share)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"shares": shares})
	return nil
}

func (a *App) handlePutPublicShare(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID, nodeID string) error {
	sha, size, tmp, err := a.receiveUpload(r, a.Config.MaxSnapshotBytes, "public share")
	if err != nil {
		return err
	}
	defer a.Blobs.RemoveTemp(tmp)
	var result publicShareJSON
	var oldSHA string
	err = a.Store.Tx(r.Context(), func(tx pgx.Tx) error {
		ctx := r.Context()
		var deletedAt sql.NullInt64
		err := tx.QueryRow(ctx, `SELECT deleted_at FROM outlines WHERE id = $1 FOR UPDATE`, outlineID).Scan(&deletedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpErr(http.StatusNotFound, "outline not found")
		}
		if err != nil {
			return err
		}
		access, err := a.requireOutlineAccess(ctx, tx, actx.UserID, outlineID, memberRoleOwner)
		if err != nil {
			return err
		}
		if deletedAt.Valid {
			return httpErr(http.StatusGone, "outline deleted")
		}
		now := time.Now().UnixMilli()
		var token string
		var oldSize int64
		existingErr := tx.QueryRow(ctx, `SELECT token, sha256, size FROM outline_public_shares
			WHERE outline_id = $1 AND node_id = $2`, outlineID, nodeID).Scan(&token, &oldSHA, &oldSize)
		if existingErr != nil && !errors.Is(existingErr, pgx.ErrNoRows) {
			return existingErr
		}
		if a.Config.QuotaBytes > 0 {
			used, err := a.outlineUsedBytes(ctx, tx, access.OwnerID)
			if err != nil {
				return err
			}
			if used-oldSize+size > a.Config.QuotaBytes {
				return httpErr(http.StatusRequestEntityTooLarge, "storage quota exceeded")
			}
		}
		if errors.Is(existingErr, pgx.ErrNoRows) {
			token, err = auth.RandomToken(24)
			if err != nil {
				return err
			}
			oldSHA = ""
			_, err = tx.Exec(ctx, `INSERT INTO outline_public_shares
				(token, outline_id, node_id, created_by, sha256, size, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
				token, outlineID, nodeID, actx.UserID, sha, size, now)
		} else {
			_, err = tx.Exec(ctx, `UPDATE outline_public_shares SET sha256 = $1, size = $2, updated_at = $3
				WHERE outline_id = $4 AND node_id = $5`, sha, size, now, outlineID, nodeID)
		}
		if err != nil {
			return err
		}
		if err := a.Blobs.CommitTemp(tmp, sha); err != nil {
			return err
		}
		result = publicShareJSON{NodeID: nodeID, Token: token, UpdatedAt: now}
		return nil
	})
	if err != nil {
		return err
	}
	if oldSHA != "" && oldSHA != sha {
		_, _ = store.RemoveBlobIfUnreferenced(r.Context(), a.Store, a.Blobs, oldSHA)
	}
	writeJSON(w, http.StatusOK, map[string]any{"share": result})
	return nil
}

func (a *App) handleDeletePublicShare(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID, nodeID string) error {
	var oldSHA string
	err := a.Store.Tx(r.Context(), func(tx pgx.Tx) error {
		var deletedAt sql.NullInt64
		err := tx.QueryRow(r.Context(), `SELECT deleted_at FROM outlines WHERE id = $1 FOR UPDATE`, outlineID).Scan(&deletedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpErr(http.StatusNotFound, "outline not found")
		}
		if err != nil {
			return err
		}
		if _, err := a.requireOutlineAccess(r.Context(), tx, actx.UserID, outlineID, memberRoleOwner); err != nil {
			return err
		}
		if deletedAt.Valid {
			return httpErr(http.StatusGone, "outline deleted")
		}
		err = tx.QueryRow(r.Context(), `DELETE FROM outline_public_shares
			WHERE outline_id = $1 AND node_id = $2 RETURNING sha256`, outlineID, nodeID).Scan(&oldSHA)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpErr(http.StatusNotFound, "public share not found")
		}
		return err
	})
	if err != nil {
		return err
	}
	if oldSHA != "" {
		_, _ = store.RemoveBlobIfUnreferenced(r.Context(), a.Store, a.Blobs, oldSHA)
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (a *App) handleGetPublicShare(w http.ResponseWriter, r *http.Request, token string) error {
	var sha string
	var size int64
	err := a.Store.Pool.QueryRow(r.Context(), `SELECT p.sha256, p.size
		FROM outline_public_shares p JOIN outlines o ON o.id = p.outline_id
		WHERE p.token = $1 AND o.deleted_at IS NULL`, token).Scan(&sha, &size)
	if errors.Is(err, pgx.ErrNoRows) {
		return httpErr(http.StatusNotFound, "share not found")
	}
	if err != nil {
		return err
	}
	f, err := a.Blobs.Open(sha)
	if err != nil {
		return err
	}
	defer f.Close()
	h := w.Header()
	h.Set("Content-Type", "application/json; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Length", strconv.FormatInt(size, 10))
	w.WriteHeader(http.StatusOK)
	buf := make([]byte, 64*1024)
	_, _ = io.CopyBuffer(w, f, buf)
	return nil
}
