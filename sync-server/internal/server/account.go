package server

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"net/http"
	"time"

	"au-outline-sync/internal/auth"
	"au-outline-sync/internal/store"

	"github.com/jackc/pgx/v5"
)

type sessionJSON struct {
	ID        string  `json:"id"`
	Current   bool    `json:"current"`
	CreatedAt int64   `json:"createdAt"`
	ExpiresAt int64   `json:"expiresAt"`
	UserAgent *string `json:"userAgent"`
	IP        *string `json:"ip"`
}

func accountActionKey(ip string) string { return "account:" + ip }

func (a *App) routeAccount(w http.ResponseWriter, r *http.Request, seg []string, actx *authContext, ip string) error {
	switch {
	case len(seg) == 2 && r.Method == http.MethodPatch:
		return a.handleRenameAccount(w, r, actx)
	case len(seg) == 2:
		return httpErr(http.StatusMethodNotAllowed, "method not allowed")
	case len(seg) == 3 && seg[2] == "sessions" && r.Method == http.MethodGet:
		return a.handleListSessions(w, r, actx)
	case len(seg) == 3 && seg[2] == "sessions":
		return httpErr(http.StatusMethodNotAllowed, "method not allowed")
	case len(seg) == 4 && seg[2] == "sessions" && r.Method == http.MethodDelete:
		return a.handleDeleteSession(w, r, actx, seg[3])
	case len(seg) == 4 && seg[2] == "sessions":
		return httpErr(http.StatusMethodNotAllowed, "method not allowed")
	case len(seg) == 3 && seg[2] == "password" && r.Method == http.MethodPost:
		return a.handleChangePassword(w, r, actx, ip)
	case len(seg) == 3 && seg[2] == "password":
		return httpErr(http.StatusMethodNotAllowed, "method not allowed")
	case len(seg) == 3 && seg[2] == "delete" && r.Method == http.MethodPost:
		return a.handleDeleteAccount(w, r, actx, ip)
	case len(seg) == 3 && seg[2] == "delete":
		return httpErr(http.StatusMethodNotAllowed, "method not allowed")
	default:
		return httpErr(http.StatusNotFound, "not found")
	}
}

func (a *App) handleRenameAccount(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	body, err := readJSONObject(r)
	if err != nil {
		return err
	}
	raw, err := requiredString(body, "username", auth.UsernameMaxLen)
	if err != nil {
		return err
	}
	username, err := auth.ValidateUsername(raw)
	if err != nil {
		return httpErr(http.StatusBadRequest, err.Error())
	}
	var createdAt int64
	var role string
	err = a.Store.Pool.QueryRow(r.Context(),
		"UPDATE users SET username = $1 WHERE id = $2 RETURNING created_at, role", username, actx.UserID).Scan(&createdAt, &role)
	if err != nil {
		if store.IsUniqueViolation(err) {
			return httpErr(http.StatusConflict, "username is already taken")
		}
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user": userFromRow(actx.UserID, username, role, createdAt),
	})
	return nil
}

func (a *App) handleListSessions(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	rows, err := a.Store.Pool.Query(r.Context(), `SELECT token_hash, created_at, expires_at, user_agent, ip
		FROM sessions WHERE user_id = $1 AND expires_at > $2
		ORDER BY created_at DESC, ctid DESC`, actx.UserID, time.Now().UnixMilli())
	if err != nil {
		return err
	}
	defer rows.Close()
	sessions := make([]sessionJSON, 0)
	for rows.Next() {
		var s sessionJSON
		var ua, ip sql.NullString
		if err := rows.Scan(&s.ID, &s.CreatedAt, &s.ExpiresAt, &ua, &ip); err != nil {
			return err
		}
		if ua.Valid {
			v := ua.String
			s.UserAgent = &v
		}
		if ip.Valid {
			v := ip.String
			s.IP = &v
		}
		s.Current = s.ID == actx.SessionTokenHash
		sessions = append(sessions, s)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": sessions})
	return nil
}

func (a *App) handleDeleteSession(w http.ResponseWriter, r *http.Request, actx *authContext, id string) error {
	if id == "" {
		return httpErr(http.StatusNotFound, "session not found")
	}
	tag, err := a.Store.Pool.Exec(r.Context(),
		"DELETE FROM sessions WHERE token_hash = $1 AND user_id = $2", id, actx.UserID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return httpErr(http.StatusNotFound, "session not found")
	}
	if id == actx.SessionTokenHash {
		w.Header().Set("Set-Cookie", auth.ClearAuthCookie(a.secureCookies(r)))
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (a *App) checkAccountRate(w http.ResponseWriter, ip string) (bool, error) {
	if ok, retry := a.Limiter.Check(accountActionKey(ip), accountRateLim, accountRateWin); !ok {
		rateLimited(w, retry, "too many account attempts; try again later")
		return false, nil
	}
	return true, nil
}

func (a *App) verifyCurrentPassword(ctx context.Context, userID, password string) (bool, error) {
	var stored string
	err := a.Store.Pool.QueryRow(ctx, "SELECT password_hash FROM users WHERE id = $1", userID).Scan(&stored)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	var ok bool
	err = a.gate.run(func() {
		ok = auth.VerifyPassword(password, stored)
	})
	return ok, err
}

func (a *App) handleChangePassword(w http.ResponseWriter, r *http.Request, actx *authContext, ip string) error {
	if ok, err := a.checkAccountRate(w, ip); err != nil || !ok {
		return err
	}
	body, err := readJSONObject(r)
	if err != nil {
		return err
	}
	currentPassword, err := requiredString(body, "currentPassword", auth.PasswordMaxLen)
	if err != nil {
		return err
	}
	newPassword, ok := stringValue(body, "newPassword")
	if !ok || newPassword == "" {
		return httpErr(http.StatusBadRequest, "newPassword is required")
	}
	matches, err := a.verifyCurrentPassword(r.Context(), actx.UserID, currentPassword)
	if err != nil {
		return err
	}
	if !matches {
		a.Limiter.Hit(accountActionKey(ip), accountRateWin)
		return httpErr(http.StatusForbidden, "current password is incorrect")
	}
	if err := auth.ValidatePassword(newPassword); err != nil {
		return httpErr(http.StatusBadRequest, err.Error())
	}
	var newHash string
	var hashErr error
	if err := a.gate.run(func() {
		newHash, hashErr = auth.HashPassword(newPassword)
	}); err != nil {
		return err
	}
	if hashErr != nil {
		return hashErr
	}
	now := time.Now().UnixMilli()
	var newToken string
	var username, role string
	var createdAt int64
	err = a.Store.Tx(r.Context(), func(tx pgx.Tx) error {
		if err := tx.QueryRow(r.Context(),
			"UPDATE users SET password_hash = $1 WHERE id = $2 RETURNING username, role, created_at",
			newHash, actx.UserID).Scan(&username, &role, &createdAt); err != nil {
			return err
		}
		if _, err := tx.Exec(r.Context(), "DELETE FROM sessions WHERE user_id = $1", actx.UserID); err != nil {
			return err
		}
		if _, err := tx.Exec(r.Context(),
			"UPDATE devices SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL",
			now, actx.UserID); err != nil {
			return err
		}
		if _, err := tx.Exec(r.Context(),
			"UPDATE mcp_tokens SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL",
			now, actx.UserID); err != nil {
			return err
		}
		if _, err := tx.Exec(r.Context(),
			"UPDATE oauth_refresh_tokens SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL",
			now, actx.UserID); err != nil {
			return err
		}
		newToken, err = a.createSession(r.Context(), tx, actx.UserID, r)
		return err
	})
	if err != nil {
		return err
	}
	a.Limiter.ResetKey(accountActionKey(ip))
	w.Header().Set("Set-Cookie", auth.AuthCookie(newToken, a.secureCookies(r)))
	writeJSON(w, http.StatusOK, map[string]any{
		"user": userFromRow(actx.UserID, username, role, createdAt),
	})
	return nil
}

func (a *App) handleDeleteAccount(w http.ResponseWriter, r *http.Request, actx *authContext, ip string) error {
	if ok, err := a.checkAccountRate(w, ip); err != nil || !ok {
		return err
	}
	body, err := readJSONObject(r)
	if err != nil {
		return err
	}
	password, err := requiredString(body, "password", auth.PasswordMaxLen)
	if err != nil {
		return err
	}
	matches, err := a.verifyCurrentPassword(r.Context(), actx.UserID, password)
	if err != nil {
		return err
	}
	if !matches {
		a.Limiter.Hit(accountActionKey(ip), accountRateWin)
		return httpErr(http.StatusForbidden, "current password is incorrect")
	}
	var shas []string
	err = a.Store.Tx(r.Context(), func(tx pgx.Tx) error {
		rows, err := tx.Query(r.Context(), `SELECT DISTINCT sha256 FROM (
			SELECT u.sha256 FROM outline_updates u JOIN outlines o ON o.id = u.outline_id WHERE o.owner_id = $1
			UNION
			SELECT s.sha256 FROM snapshots s JOIN outlines o ON o.id = s.outline_id WHERE o.owner_id = $1
			UNION
			SELECT p.sha256 FROM outline_public_shares p JOIN outlines o ON o.id = p.outline_id WHERE o.owner_id = $1
			UNION
			SELECT pu.sha256 FROM people_updates pu WHERE pu.user_id = $1
			UNION
			SELECT ps.sha256 FROM people_snapshots ps WHERE ps.user_id = $1
		) refs`, actx.UserID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var sha string
			if err := rows.Scan(&sha); err != nil {
				rows.Close()
				return err
			}
			shas = append(shas, sha)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
		_, err = tx.Exec(r.Context(), "DELETE FROM users WHERE id = $1", actx.UserID)
		return err
	})
	if err != nil {
		return err
	}
	a.Limiter.ResetKey(accountActionKey(ip))
	for _, sha := range shas {
		if _, err := store.RemoveBlobIfUnreferenced(r.Context(), a.Store, a.Blobs, sha); err != nil {
			log.Printf("[sync-server] blob cleanup after account delete: %v", err)
		}
	}
	w.Header().Set("Set-Cookie", auth.ClearAuthCookie(a.secureCookies(r)))
	w.WriteHeader(http.StatusNoContent)
	return nil
}
