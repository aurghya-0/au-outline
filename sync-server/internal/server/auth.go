package server

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"au-outline-sync/internal/auth"
	"au-outline-sync/internal/config"
	"au-outline-sync/internal/store"

	"github.com/jackc/pgx/v5"
)

type authContext struct {
	Kind             string
	UserID           string
	Username         string
	Role             string
	CreatedAt        int64
	SessionTokenHash string
	DeviceID         string
}

type userInfo struct {
	ID        string `json:"id"`
	Username  string `json:"username"`
	Role      string `json:"role"`
	CreatedAt int64  `json:"createdAt"`
}

func (a *App) authenticate(r *http.Request) (*authContext, error) {
	ctx := r.Context()
	if token, present := auth.BearerToken(r); present {
		if token == "" || len(token) > 512 {
			return nil, nil
		}
		if !strings.HasPrefix(token, auth.DeviceTokenPrefix) {
			return nil, nil
		}
		hash := auth.HashToken(token)
		var deviceID, userID, username, role string
		var createdAt int64
		err := a.Store.Pool.QueryRow(ctx, `
			SELECT d.id, d.user_id, u.username, u.role, u.created_at
			FROM devices d JOIN users u ON u.id = d.user_id
			WHERE d.token_hash = $1 AND d.revoked_at IS NULL AND u.disabled_at IS NULL`, hash).
			Scan(&deviceID, &userID, &username, &role, &createdAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		_, _ = a.Store.Pool.Exec(ctx, "UPDATE devices SET last_seen_at = $1 WHERE id = $2", time.Now().UnixMilli(), deviceID)
		return &authContext{Kind: "device", UserID: userID, Username: username, Role: role, CreatedAt: createdAt, DeviceID: deviceID}, nil
	}
	token := auth.SessionCookieFromRequest(r)
	if token == "" || len(token) > 512 {
		return nil, nil
	}
	hash := auth.HashToken(token)
	var userID, username, role string
	var createdAt int64
	err := a.Store.Pool.QueryRow(ctx, `
		SELECT s.user_id, u.username, u.role, u.created_at
		FROM sessions s JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = $1 AND s.expires_at > $2 AND u.disabled_at IS NULL`,
		hash, time.Now().UnixMilli()).Scan(&userID, &username, &role, &createdAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &authContext{Kind: "session", UserID: userID, Username: username, Role: role, CreatedAt: createdAt, SessionTokenHash: hash}, nil
}

func (a *App) requireAuth(r *http.Request) (*authContext, error) {
	actx, err := a.authenticate(r)
	if err != nil {
		return nil, err
	}
	if actx == nil {
		return nil, httpErr(http.StatusUnauthorized, "authentication required")
	}
	return actx, nil
}

func (a *App) requireSession(r *http.Request) (*authContext, error) {
	actx, err := a.requireAuth(r)
	if err != nil {
		return nil, err
	}
	if actx.Kind != "session" {
		return nil, httpErr(http.StatusForbidden, "web session required")
	}
	return actx, nil
}

func (a *App) secureCookies(r *http.Request) bool {
	if strings.HasPrefix(strings.ToLower(a.Config.PublicURL), "https://") {
		return true
	}
	return requestIsHTTPS(r, a.Config)
}

func (a *App) requestUserAgent(r *http.Request) *string {
	ua := strings.TrimSpace(r.Header.Get("User-Agent"))
	if ua == "" {
		return nil
	}
	ua = truncateString(ua, 512)
	return &ua
}

func (a *App) requestIP(r *http.Request) *string {
	ip := clientIP(r, a.Config.TrustProxy)
	if ip == "" {
		return nil
	}
	return &ip
}

func (a *App) createSession(ctx context.Context, tx store.Querier, userID string, r *http.Request) (string, error) {
	token, err := auth.NewSessionToken()
	if err != nil {
		return "", err
	}
	now := time.Now()
	var ua, ip any
	if v := a.requestUserAgent(r); v != nil {
		ua = *v
	}
	if v := a.requestIP(r); v != nil {
		ip = *v
	}
	_, err = tx.Exec(ctx, `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent, ip)
		VALUES ($1, $2, $3, $4, $5, $6)`,
		auth.HashToken(token), userID, now.UnixMilli(), now.Add(config.SessionTTL).UnixMilli(), ua, ip)
	if err != nil {
		return "", err
	}
	return token, nil
}

func userFromRow(id, username, role string, createdAt int64) userInfo {
	if role == "" {
		role = auth.RoleUser
	}
	return userInfo{ID: id, Username: username, Role: role, CreatedAt: createdAt}
}
