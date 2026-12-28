package server

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"

	"au-outline-sync/internal/auth"
	"au-outline-sync/internal/store"

	"github.com/jackc/pgx/v5"
)

const (
	authUserLimit   = 10
	authIPLimit     = 30
	authWindow      = 5 * time.Minute
	signupLimit     = 5
	signupWindow    = 10 * time.Minute
	accountRateLim  = 10
	accountRateWin  = 5 * time.Minute
	invalidLoginMsg = "invalid username or password"
)

type credUser struct {
	ID           string
	Username     string
	Role         string
	PasswordHash string
	CreatedAt    int64
	DisabledAt   *int64
}

type deviceJSON struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	CreatedAt  int64  `json:"createdAt"`
	LastSeenAt *int64 `json:"lastSeenAt"`
	RevokedAt  *int64 `json:"revokedAt"`
}

func nullInt64Ptr(v sql.NullInt64) *int64 {
	if !v.Valid {
		return nil
	}
	n := v.Int64
	return &n
}

func (a *App) findCredUser(ctx context.Context, username string) (*credUser, error) {
	var u credUser
	var disabled sql.NullInt64
	err := a.Store.Pool.QueryRow(ctx, `SELECT id, username, role, password_hash, created_at, disabled_at
		FROM users WHERE username = $1`, username).
		Scan(&u.ID, &u.Username, &u.Role, &u.PasswordHash, &u.CreatedAt, &disabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	u.DisabledAt = nullInt64Ptr(disabled)
	return &u, nil
}

func loginUserKey(ip, username string) string { return "login:user:" + ip + ":" + username }
func loginIPKey(ip string) string             { return "login:ip:" + ip }

func (a *App) checkLoginLimit(ip, username string) (bool, time.Duration) {
	if ok, retry := a.Limiter.Check(loginUserKey(ip, username), authUserLimit, authWindow); !ok {
		return false, retry
	}
	if ok, retry := a.Limiter.Check(loginIPKey(ip), authIPLimit, authWindow); !ok {
		return false, retry
	}
	return true, 0
}

func (a *App) recordLoginFailure(ip, username string) {
	a.Limiter.Hit(loginUserKey(ip, username), authWindow)
	a.Limiter.Hit(loginIPKey(ip), authWindow)
}

func (a *App) clearLoginUser(ip, username string) {
	a.Limiter.ResetKey(loginUserKey(ip, username))
}

// verifyCredentials validates username/password, counting failures against login limits and
// transparently upgrading legacy scrypt hashes to Argon2id.
func (a *App) verifyCredentials(ctx context.Context, usernameRaw, password, ip string) (*credUser, error) {
	normalized := auth.NormalizeUsername(usernameRaw)
	user, err := a.findCredUser(ctx, normalized)
	if err != nil {
		return nil, err
	}
	var verified bool
	gateErr := a.gate.run(func() {
		if user == nil || user.DisabledAt != nil {
			auth.DummyVerify(password)
			return
		}
		verified = auth.VerifyPassword(password, user.PasswordHash)
	})
	if gateErr != nil {
		return nil, gateErr
	}
	if user == nil || user.DisabledAt != nil || !verified {
		a.recordLoginFailure(ip, normalized)
		return nil, httpErr(http.StatusUnauthorized, invalidLoginMsg)
	}
	a.clearLoginUser(ip, normalized)
	if auth.IsLegacyHash(user.PasswordHash) {
		var newHash string
		var hashErr error
		if err := a.gate.run(func() {
			newHash, hashErr = auth.HashPassword(password)
		}); err != nil {
			return nil, err
		}
		if hashErr != nil {
			return nil, hashErr
		}
		if _, err := a.Store.Pool.Exec(ctx, "UPDATE users SET password_hash = $1 WHERE id = $2", newHash, user.ID); err != nil {
			return nil, err
		}
		user.PasswordHash = newHash
	}
	return user, nil
}

func (a *App) routeAuth(w http.ResponseWriter, r *http.Request, seg []string, ip string) error {
	if len(seg) != 3 {
		return httpErr(http.StatusNotFound, "not found")
	}
	switch seg[2] {
	case "login":
		if err := methodNotAllowed(r, http.MethodPost); err != nil {
			return err
		}
		return a.handleLogin(w, r, ip)
	case "signup":
		if err := methodNotAllowed(r, http.MethodPost); err != nil {
			return err
		}
		return a.handleSignup(w, r, ip)
	case "device-token":
		if err := methodNotAllowed(r, http.MethodPost); err != nil {
			return err
		}
		return a.handleDeviceToken(w, r, ip)
	case "logout":
		if err := methodNotAllowed(r, http.MethodPost); err != nil {
			return err
		}
		return a.handleLogout(w, r)
	case "me":
		if err := methodNotAllowed(r, http.MethodGet); err != nil {
			return err
		}
		return a.handleMe(w, r)
	default:
		return httpErr(http.StatusNotFound, "not found")
	}
}

func (a *App) readCredentialsBody(r *http.Request) (username, password string, body map[string]any, err error) {
	body, err = readJSONObject(r)
	if err != nil {
		return "", "", nil, err
	}
	username, err = requiredString(body, "username", auth.UsernameMaxLen)
	if err != nil {
		return "", "", nil, err
	}
	password, err = requiredString(body, "password", auth.PasswordMaxLen)
	if err != nil {
		return "", "", nil, err
	}
	return username, password, body, nil
}

func (a *App) handleLogin(w http.ResponseWriter, r *http.Request, ip string) error {
	username, password, _, err := a.readCredentialsBody(r)
	if err != nil {
		return err
	}
	normalized := auth.NormalizeUsername(username)
	if ok, retry := a.checkLoginLimit(ip, normalized); !ok {
		rateLimited(w, retry, "too many login attempts; try again later")
		return nil
	}
	user, err := a.verifyCredentials(r.Context(), username, password, ip)
	if err != nil {
		return err
	}
	token, err := a.createSession(r.Context(), a.Store.Pool, user.ID, r)
	if err != nil {
		return err
	}
	w.Header().Set("Set-Cookie", auth.AuthCookie(token, a.secureCookies(r)))
	writeJSON(w, http.StatusOK, map[string]any{
		"user": userFromRow(user.ID, user.Username, user.Role, user.CreatedAt),
	})
	return nil
}

func (a *App) handleDeviceToken(w http.ResponseWriter, r *http.Request, ip string) error {
	username, password, body, err := a.readCredentialsBody(r)
	if err != nil {
		return err
	}
	name := optionalString(body, "deviceName", 120)
	normalized := auth.NormalizeUsername(username)
	if ok, retry := a.checkLoginLimit(ip, normalized); !ok {
		rateLimited(w, retry, "too many login attempts; try again later")
		return nil
	}
	user, err := a.verifyCredentials(r.Context(), username, password, ip)
	if err != nil {
		return err
	}
	device, token, err := a.createDevice(r.Context(), a.Store.Pool, user.ID, name)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"user":   userFromRow(user.ID, user.Username, user.Role, user.CreatedAt),
		"device": device,
		"token":  token,
	})
	return nil
}

func (a *App) handleSignup(w http.ResponseWriter, r *http.Request, ip string) error {
	if !a.Config.SignupEnabled {
		return httpErr(http.StatusForbidden, "signup is disabled")
	}
	if allowed, retry := a.Limiter.Allow("signup:"+ip, signupLimit, signupWindow); !allowed {
		rateLimited(w, retry, "too many signup attempts; try again later")
		return nil
	}
	username, password, _, err := a.readCredentialsBody(r)
	if err != nil {
		return err
	}
	normalized, err := auth.ValidateUsername(username)
	if err != nil {
		return httpErr(http.StatusBadRequest, "username must be 1-64 letters, digits, dot, underscore or hyphen")
	}
	if err := auth.ValidatePassword(password); err != nil {
		return httpErr(http.StatusBadRequest, err.Error())
	}
	var hash string
	var hashErr error
	if err := a.gate.run(func() {
		hash, hashErr = auth.HashPassword(password)
	}); err != nil {
		return err
	}
	if hashErr != nil {
		return hashErr
	}
	id, err := auth.RandomID("usr_", 12)
	if err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	var token string
	err = a.Store.Tx(r.Context(), func(tx pgx.Tx) error {
		if _, err := tx.Exec(r.Context(),
			"INSERT INTO users (id, username, password_hash, created_at) VALUES ($1, $2, $3, $4)",
			id, normalized, hash, now); err != nil {
			return err
		}
		token, err = a.createSession(r.Context(), tx, id, r)
		return err
	})
	if err != nil {
		if store.IsUniqueViolation(err) {
			return httpErr(http.StatusConflict, "username is already taken")
		}
		return err
	}
	w.Header().Set("Set-Cookie", auth.AuthCookie(token, a.secureCookies(r)))
	writeJSON(w, http.StatusCreated, map[string]any{
		"user": userFromRow(id, normalized, auth.RoleUser, now),
	})
	return nil
}

func (a *App) handleLogout(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if token, present := auth.BearerToken(r); present {
		if token != "" {
			hash := auth.HashToken(token)
			if _, err := a.Store.Pool.Exec(ctx,
				"UPDATE devices SET revoked_at = $1 WHERE token_hash = $2 AND revoked_at IS NULL",
				time.Now().UnixMilli(), hash); err != nil {
				return err
			}
		}
	} else if token := auth.SessionCookieFromRequest(r); token != "" {
		if _, err := a.Store.Pool.Exec(ctx, "DELETE FROM sessions WHERE token_hash = $1", auth.HashToken(token)); err != nil {
			return err
		}
	}
	w.Header().Set("Set-Cookie", auth.ClearAuthCookie(a.secureCookies(r)))
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (a *App) handleMe(w http.ResponseWriter, r *http.Request) error {
	actx, err := a.requireAuth(r)
	if err != nil {
		return err
	}
	var deviceID *string
	if actx.DeviceID != "" {
		id := actx.DeviceID
		deviceID = &id
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user":     userFromRow(actx.UserID, actx.Username, actx.Role, actx.CreatedAt),
		"auth":     actx.Kind,
		"deviceId": deviceID,
	})
	return nil
}

func (a *App) createDevice(ctx context.Context, q store.Querier, userID, nameInput string) (deviceJSON, string, error) {
	name := strings.TrimSpace(nameInput)
	name = truncateString(name, 120)
	if name == "" {
		name = "Device"
	}
	id, err := auth.RandomID("dev_", 8)
	if err != nil {
		return deviceJSON{}, "", err
	}
	token, err := auth.NewDeviceToken()
	if err != nil {
		return deviceJSON{}, "", err
	}
	now := time.Now().UnixMilli()
	if _, err := q.Exec(ctx, `INSERT INTO devices (id, user_id, name, token_hash, created_at)
		VALUES ($1, $2, $3, $4, $5)`, id, userID, name, auth.HashToken(token), now); err != nil {
		return deviceJSON{}, "", err
	}
	return deviceJSON{ID: id, Name: name, CreatedAt: now}, token, nil
}
