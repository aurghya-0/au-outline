package server

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"html/template"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"au-outline-sync/internal/auth"

	"github.com/jackc/pgx/v5"
)

const (
	oauthClientPrefix  = "aoc_"
	oauthSecretPrefix  = "aos_"
	oauthScope         = "mcp"
	oauthCodeTTL       = 10 * time.Minute
	oauthAccessTTL     = time.Hour
	oauthRefreshTTL    = 30 * 24 * time.Hour
	oauthMaxBodyBytes  = 64 * 1024
	oauthMaxRedirects  = 10
	oauthMaxRedirectLn = 2048
	oauthMaxUserClient = 50
	oauthMaxDCRClients = 5000
	oauthRegisterLimit = 20
	oauthRegisterWin   = time.Hour
	oauthTokenLimit    = 60
	oauthTokenWindow   = time.Minute
)

var defaultOAuthRedirectURIs = []string{
	"http://localhost/oauth/callback",
	"http://127.0.0.1/oauth/callback",
}

type oauthClient struct {
	ID           string
	UserID       *string
	Name         string
	SecretHash   *string
	RedirectURIs []string
}

type oauthClientJSON struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	RedirectURIs []string `json:"redirectUris"`
	HasSecret    bool     `json:"hasSecret"`
	CreatedAt    int64    `json:"createdAt"`
	RevokedAt    *int64   `json:"revokedAt"`
}

// oauthError is an RFC 6749 error response.
type oauthError struct {
	Status      int
	Code        string
	Description string
}

func (e *oauthError) Error() string { return e.Code + ": " + e.Description }

func oauthErr(status int, code, description string) *oauthError {
	return &oauthError{Status: status, Code: code, Description: description}
}

func writeOAuthJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
	writeJSON(w, status, body)
}

func writeOAuthError(w http.ResponseWriter, e *oauthError) {
	if e.Status == http.StatusUnauthorized {
		w.Header().Set("WWW-Authenticate", `Basic realm="au-outline"`)
	}
	writeOAuthJSON(w, e.Status, map[string]string{"error": e.Code, "error_description": e.Description})
}

// ---- discovery ----

func (a *App) issuer(r *http.Request) string { return allowedOrigin(r, a.Config) }

func (a *App) mcpResourceURL(r *http.Request) string { return a.issuer(r) + "/api/mcp" }

func (a *App) protectedResourceMetadataURL(r *http.Request) string {
	return a.issuer(r) + "/.well-known/oauth-protected-resource/api/mcp"
}

func isWellKnownOAuthPath(path string) bool {
	return strings.HasPrefix(path, "/.well-known/oauth-") || path == "/.well-known/openid-configuration"
}

func (a *App) serveWellKnown(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	issuer := a.issuer(r)
	w.Header().Set("Access-Control-Allow-Origin", "*")
	switch {
	case r.URL.Path == "/.well-known/oauth-protected-resource" || r.URL.Path == "/.well-known/oauth-protected-resource/api/mcp":
		writeJSON(w, http.StatusOK, map[string]any{
			"resource":                 issuer + "/api/mcp",
			"authorization_servers":    []string{issuer},
			"bearer_methods_supported": []string{"header"},
			"scopes_supported":         []string{oauthScope},
			"resource_name":            "Au Outline MCP",
		})
	case r.URL.Path == "/.well-known/oauth-authorization-server" || r.URL.Path == "/.well-known/openid-configuration":
		writeJSON(w, http.StatusOK, map[string]any{
			"issuer":                                         issuer,
			"authorization_endpoint":                         issuer + "/api/oauth/authorize",
			"token_endpoint":                                 issuer + "/api/oauth/token",
			"registration_endpoint":                          issuer + "/api/oauth/register",
			"response_types_supported":                       []string{"code"},
			"grant_types_supported":                          []string{"authorization_code", "refresh_token"},
			"code_challenge_methods_supported":               []string{"S256"},
			"token_endpoint_auth_methods_supported":          []string{"client_secret_basic", "client_secret_post", "none"},
			"scopes_supported":                               []string{oauthScope},
			"authorization_response_iss_parameter_supported": true,
		})
	default:
		writeError(w, http.StatusNotFound, "not found")
	}
}

// ---- redirect URI handling ----

func isLoopbackHost(host string) bool {
	h := strings.ToLower(host)
	if h == "localhost" {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

func validateRedirectURI(raw string) error {
	if raw == "" || len(raw) > oauthMaxRedirectLn {
		return errors.New("invalid redirect URI")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" || u.Fragment != "" || u.User != nil {
		return errors.New("invalid redirect URI")
	}
	switch strings.ToLower(u.Scheme) {
	case "https":
		if u.Hostname() == "" {
			return errors.New("invalid redirect URI")
		}
	case "http":
		if !isLoopbackHost(u.Hostname()) {
			return errors.New("http redirect URIs must use a loopback host")
		}
	case "javascript", "data", "vbscript", "file", "about", "blob":
		return errors.New("unsupported redirect URI scheme")
	}
	return nil
}

func normalizeRedirectURIs(list []string) ([]string, error) {
	if len(list) == 0 {
		return nil, errors.New("at least one redirect URI is required")
	}
	if len(list) > oauthMaxRedirects {
		return nil, errors.New("too many redirect URIs")
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(list))
	for _, raw := range list {
		raw = strings.TrimSpace(raw)
		if err := validateRedirectURI(raw); err != nil {
			return nil, err
		}
		if !seen[raw] {
			seen[raw] = true
			out = append(out, raw)
		}
	}
	return out, nil
}

// redirectURIMatches is an exact match, except loopback http URIs may differ in port (RFC 8252 §7.3).
func redirectURIMatches(registered, requested string) bool {
	if registered == requested {
		return true
	}
	ru, err1 := url.Parse(registered)
	qu, err2 := url.Parse(requested)
	if err1 != nil || err2 != nil {
		return false
	}
	if !strings.EqualFold(ru.Scheme, "http") || !strings.EqualFold(qu.Scheme, "http") {
		return false
	}
	if !isLoopbackHost(ru.Hostname()) || !strings.EqualFold(ru.Hostname(), qu.Hostname()) {
		return false
	}
	return ru.EscapedPath() == qu.EscapedPath() && ru.RawQuery == qu.RawQuery
}

func (c *oauthClient) allowsRedirect(uri string) bool {
	for _, registered := range c.RedirectURIs {
		if redirectURIMatches(registered, uri) {
			return true
		}
	}
	return false
}

// ---- client storage ----

func (a *App) loadOAuthClient(ctx context.Context, id string) (*oauthClient, error) {
	if id == "" || len(id) > 128 {
		return nil, nil
	}
	var c oauthClient
	var uris string
	err := a.Store.Pool.QueryRow(ctx,
		`SELECT id, user_id, name, secret_hash, redirect_uris FROM oauth_clients WHERE id = $1 AND revoked_at IS NULL`, id).
		Scan(&c.ID, &c.UserID, &c.Name, &c.SecretHash, &uris)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal([]byte(uris), &c.RedirectURIs); err != nil {
		return nil, err
	}
	return &c, nil
}

func (a *App) insertOAuthClient(ctx context.Context, userID *string, name string, uris []string, withSecret bool) (id, secret string, createdAt int64, err error) {
	id, err = auth.RandomID(oauthClientPrefix, 12)
	if err != nil {
		return
	}
	var secretHash *string
	if withSecret {
		var raw string
		raw, err = auth.RandomToken(32)
		if err != nil {
			return
		}
		secret = oauthSecretPrefix + raw
		h := auth.HashToken(secret)
		secretHash = &h
	}
	encoded, err := json.Marshal(uris)
	if err != nil {
		return
	}
	createdAt = time.Now().UnixMilli()
	_, err = a.Store.Pool.Exec(ctx, `INSERT INTO oauth_clients (id, user_id, name, secret_hash, redirect_uris, created_at)
		VALUES ($1, $2, $3, $4, $5, $6)`, id, userID, name, secretHash, string(encoded), createdAt)
	return
}

// ---- client management (account-scoped) ----

func (a *App) handleListOAuthClients(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	rows, err := a.Store.Pool.Query(r.Context(), `SELECT id, name, secret_hash IS NOT NULL, redirect_uris, created_at, revoked_at
		FROM oauth_clients WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC, id ASC`, actx.UserID)
	if err != nil {
		return err
	}
	defer rows.Close()
	clients := make([]oauthClientJSON, 0)
	for rows.Next() {
		var c oauthClientJSON
		var uris string
		var revoked sql.NullInt64
		if err := rows.Scan(&c.ID, &c.Name, &c.HasSecret, &uris, &c.CreatedAt, &revoked); err != nil {
			return err
		}
		c.RevokedAt = nullInt64Ptr(revoked)
		if err := json.Unmarshal([]byte(uris), &c.RedirectURIs); err != nil {
			return err
		}
		clients = append(clients, c)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"clients": clients})
	return nil
}

func (a *App) handleCreateOAuthClient(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	body, err := readJSONObject(r)
	if err != nil {
		return err
	}
	name := strings.TrimSpace(optionalString(body, "name", 120))
	if name == "" {
		name = "OAuth client"
	}
	uris := defaultOAuthRedirectURIs
	if raw, ok := body["redirectUris"]; ok && raw != nil {
		list, ok := raw.([]any)
		if !ok {
			return httpErr(http.StatusBadRequest, "redirectUris must be an array of strings")
		}
		uris = make([]string, 0, len(list))
		for _, item := range list {
			s, ok := item.(string)
			if !ok {
				return httpErr(http.StatusBadRequest, "redirectUris must be an array of strings")
			}
			uris = append(uris, s)
		}
		if len(uris) == 0 {
			uris = defaultOAuthRedirectURIs
		}
	}
	uris, err = normalizeRedirectURIs(uris)
	if err != nil {
		return httpErr(http.StatusBadRequest, err.Error())
	}
	var count int
	if err := a.Store.Pool.QueryRow(r.Context(),
		"SELECT count(*) FROM oauth_clients WHERE user_id = $1 AND revoked_at IS NULL", actx.UserID).Scan(&count); err != nil {
		return err
	}
	if count >= oauthMaxUserClient {
		return httpErr(http.StatusConflict, "too many OAuth clients; revoke unused ones first")
	}
	id, secret, createdAt, err := a.insertOAuthClient(r.Context(), &actx.UserID, name, uris, true)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"client": oauthClientJSON{ID: id, Name: name, RedirectURIs: uris, HasSecret: true, CreatedAt: createdAt},
		"secret": secret,
	})
	return nil
}

func (a *App) handleRevokeOAuthClient(w http.ResponseWriter, r *http.Request, actx *authContext, id string) error {
	if !strings.HasPrefix(id, oauthClientPrefix) || len(id) > 128 {
		return httpErr(http.StatusBadRequest, "invalid client id")
	}
	now := time.Now().UnixMilli()
	tag, err := a.Store.Pool.Exec(r.Context(),
		"UPDATE oauth_clients SET revoked_at = $1 WHERE id = $2 AND user_id = $3 AND revoked_at IS NULL", now, id, actx.UserID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return httpErr(http.StatusNotFound, "client not found")
	}
	if err := a.revokeOAuthClientTokens(r.Context(), id, "", now); err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]bool{"revoked": true})
	return nil
}

// revokeOAuthClientTokens revokes access/refresh tokens issued to a client, optionally for one user only.
func (a *App) revokeOAuthClientTokens(ctx context.Context, clientID, userID string, now int64) error {
	if _, err := a.Store.Pool.Exec(ctx, `UPDATE mcp_tokens SET revoked_at = $1
		WHERE oauth_client_id = $2 AND ($3 = '' OR user_id = $3) AND revoked_at IS NULL`, now, clientID, userID); err != nil {
		return err
	}
	_, err := a.Store.Pool.Exec(ctx, `UPDATE oauth_refresh_tokens SET revoked_at = $1
		WHERE client_id = $2 AND ($3 = '' OR user_id = $3) AND revoked_at IS NULL`, now, clientID, userID)
	return err
}

// ---- dynamic client registration (RFC 7591) ----

func (a *App) handleOAuthRegister(w http.ResponseWriter, r *http.Request, ip string) error {
	if err := methodNotAllowed(r, http.MethodPost); err != nil {
		return err
	}
	if allowed, retry := a.Limiter.Allow("oauth-register:"+ip, oauthRegisterLimit, oauthRegisterWin); !allowed {
		rateLimited(w, retry, "too many registrations; try again later")
		return nil
	}
	body, err := readJSONObject(r)
	if err != nil {
		writeOAuthError(w, oauthErr(http.StatusBadRequest, "invalid_client_metadata", "request body must be a JSON object"))
		return nil
	}
	var uris []string
	if list, ok := body["redirect_uris"].([]any); ok {
		for _, item := range list {
			s, ok := item.(string)
			if !ok {
				writeOAuthError(w, oauthErr(http.StatusBadRequest, "invalid_redirect_uri", "redirect_uris must be strings"))
				return nil
			}
			uris = append(uris, s)
		}
	}
	uris, err = normalizeRedirectURIs(uris)
	if err != nil {
		writeOAuthError(w, oauthErr(http.StatusBadRequest, "invalid_redirect_uri", err.Error()))
		return nil
	}
	method := optionalString(body, "token_endpoint_auth_method", 64)
	switch method {
	case "", "none":
		method = "none"
	case "client_secret_basic", "client_secret_post":
	default:
		writeOAuthError(w, oauthErr(http.StatusBadRequest, "invalid_client_metadata", "unsupported token_endpoint_auth_method"))
		return nil
	}
	name := strings.TrimSpace(optionalString(body, "client_name", 120))
	if name == "" {
		name = "MCP client"
	}
	var count int
	if err := a.Store.Pool.QueryRow(r.Context(),
		"SELECT count(*) FROM oauth_clients WHERE user_id IS NULL AND revoked_at IS NULL").Scan(&count); err != nil {
		return err
	}
	if count >= oauthMaxDCRClients {
		writeOAuthError(w, oauthErr(http.StatusServiceUnavailable, "temporarily_unavailable", "client registration is full"))
		return nil
	}
	id, secret, createdAt, err := a.insertOAuthClient(r.Context(), nil, name, uris, method != "none")
	if err != nil {
		return err
	}
	resp := map[string]any{
		"client_id":                  id,
		"client_id_issued_at":        createdAt / 1000,
		"client_name":                name,
		"redirect_uris":              uris,
		"grant_types":                []string{"authorization_code", "refresh_token"},
		"response_types":             []string{"code"},
		"token_endpoint_auth_method": method,
		"scope":                      oauthScope,
	}
	if secret != "" {
		resp["client_secret"] = secret
		resp["client_secret_expires_at"] = 0
	}
	writeOAuthJSON(w, http.StatusCreated, resp)
	return nil
}

// ---- authorization endpoint ----

type authorizeParams struct {
	ClientID      string
	RedirectURI   string
	State         string
	CodeChallenge string
}

type authorizePage struct {
	Params     authorizeParams
	ClientName string
	Username   string
	CSRF       string
	Error      string
	SignedIn   bool
}

// The referrer meta tag overrides the server/proxy "no-referrer" header, under which browsers
// send "Origin: null" on the form POST and originAllowed rejects it.
var authorizeTemplate = template.Must(template.New("authorize").Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="same-origin">
<title>Authorize access · Au Outline</title>
<style>
body{font:16px/1.5 system-ui,sans-serif;background:#f5f5f4;color:#1c1917;margin:0;display:grid;place-items:center;min-height:100vh}
main{background:#fff;border:1px solid #d6d3d1;border-radius:12px;padding:28px;max-width:400px;width:calc(100% - 32px)}
h1{font-size:1.25rem;margin:0 0 12px}label{display:block;margin:12px 0 4px;font-size:.9rem}
input[type=text],input[type=password]{width:100%;box-sizing:border-box;padding:8px;border:1px solid #a8a29e;border-radius:6px;font:inherit}
.row{display:flex;gap:8px;margin-top:20px}button{flex:1;padding:10px;border-radius:6px;border:1px solid #a8a29e;background:#fff;font:inherit;cursor:pointer}
button.primary{background:#1c1917;color:#fff;border-color:#1c1917}.err{color:#b91c1c;margin:8px 0}.muted{color:#57534e;font-size:.9rem}
</style></head><body><main>
<h1>Authorize “{{.ClientName}}”</h1>
<p class="muted">This application wants to read and (if you enable writes in the app) edit your Au Outline outlines through MCP, using the Au Outline app you have open.</p>
{{if .Error}}<p class="err" role="alert">{{.Error}}</p>{{end}}
<form method="post" action="/api/oauth/authorize">
<input type="hidden" name="client_id" value="{{.Params.ClientID}}">
<input type="hidden" name="redirect_uri" value="{{.Params.RedirectURI}}">
<input type="hidden" name="state" value="{{.Params.State}}">
<input type="hidden" name="code_challenge" value="{{.Params.CodeChallenge}}">
<input type="hidden" name="code_challenge_method" value="S256">
<input type="hidden" name="response_type" value="code">
{{if .SignedIn}}<p>Signed in as <strong>{{.Username}}</strong>.</p><input type="hidden" name="csrf" value="{{.CSRF}}">
{{else}}<label for="u">Username</label><input id="u" type="text" name="username" autocomplete="username" required autofocus>
<label for="p">Password</label><input id="p" type="password" name="password" autocomplete="current-password" required>{{end}}
<div class="row"><button type="submit" name="decision" value="deny" formnovalidate>Deny</button>
<button class="primary" type="submit" name="decision" value="approve">{{if .SignedIn}}Allow{{else}}Sign in and allow{{end}}</button></div>
</form></main></body></html>`))

var authorizeErrorTemplate = template.Must(template.New("error").Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Authorization error · Au Outline</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:420px;margin:15vh auto;padding:0 16px}</style></head>
<body><h1>Authorization error</h1><p>{{.}}</p></body></html>`))

func writeAuthorizeHTML(w http.ResponseWriter, status int, t *template.Template, data any) {
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'")
	w.WriteHeader(status)
	_ = t.Execute(w, data)
}

func oauthCSRF(actx *authContext, clientID string) string {
	return auth.HashToken("oauth-csrf\x00" + actx.SessionTokenHash + "\x00" + clientID)
}

func (a *App) currentWebSession(r *http.Request) *authContext {
	actx, err := a.authenticate(r)
	if err != nil || actx == nil || actx.Kind != "session" {
		return nil
	}
	return actx
}

type authorizeRequest struct {
	client *oauthClient
	params authorizeParams
	// redirectErr is set when the request is malformed but the redirect URI is trusted.
	redirectErr *oauthError
}

// parseAuthorize validates the request. A non-nil error means the client/redirect cannot be trusted
// and an error page must be shown instead of redirecting.
func (a *App) parseAuthorize(r *http.Request, v url.Values) (*authorizeRequest, error) {
	clientID := v.Get("client_id")
	redirectURI := v.Get("redirect_uri")
	client, err := a.loadOAuthClient(r.Context(), clientID)
	if err != nil {
		return nil, err
	}
	if client == nil {
		return nil, httpErr(http.StatusBadRequest, "Unknown or revoked client.")
	}
	if redirectURI == "" || !client.allowsRedirect(redirectURI) {
		return nil, httpErr(http.StatusBadRequest, "The redirect URI is not registered for this client.")
	}
	req := &authorizeRequest{client: client, params: authorizeParams{
		ClientID:      clientID,
		RedirectURI:   redirectURI,
		State:         v.Get("state"),
		CodeChallenge: v.Get("code_challenge"),
	}}
	switch {
	case v.Get("response_type") != "code":
		req.redirectErr = oauthErr(0, "unsupported_response_type", "response_type must be code")
	case req.params.CodeChallenge == "" || len(req.params.CodeChallenge) > 128 || v.Get("code_challenge_method") != "S256":
		req.redirectErr = oauthErr(0, "invalid_request", "PKCE with code_challenge_method=S256 is required")
	case v.Get("resource") != "" && v.Get("resource") != a.mcpResourceURL(r):
		req.redirectErr = oauthErr(0, "invalid_target", "unknown resource")
	}
	return req, nil
}

func (a *App) redirectAuthorize(w http.ResponseWriter, r *http.Request, p authorizeParams, params map[string]string) {
	u, err := url.Parse(p.RedirectURI)
	if err != nil {
		writeAuthorizeHTML(w, http.StatusBadRequest, authorizeErrorTemplate, "Invalid redirect URI.")
		return
	}
	q := u.Query()
	for k, val := range params {
		q.Set(k, val)
	}
	if p.State != "" {
		q.Set("state", p.State)
	}
	q.Set("iss", a.issuer(r))
	u.RawQuery = q.Encode()
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, u.String(), http.StatusSeeOther)
}

func (a *App) handleOAuthAuthorize(w http.ResponseWriter, r *http.Request, ip string) error {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		return httpErr(http.StatusMethodNotAllowed, "method not allowed")
	}
	values := r.URL.Query()
	if r.Method == http.MethodPost {
		r.Body = http.MaxBytesReader(w, r.Body, oauthMaxBodyBytes)
		if err := r.ParseForm(); err != nil {
			return httpErr(http.StatusBadRequest, "invalid form body")
		}
		values = r.PostForm
	}
	req, err := a.parseAuthorize(r, values)
	if err != nil {
		status, msg := errorFrom(err)
		if status >= 500 {
			return err
		}
		writeAuthorizeHTML(w, status, authorizeErrorTemplate, msg)
		return nil
	}
	if req.redirectErr != nil {
		a.redirectAuthorize(w, r, req.params, map[string]string{
			"error": req.redirectErr.Code, "error_description": req.redirectErr.Description,
		})
		return nil
	}
	session := a.currentWebSession(r)
	page := authorizePage{Params: req.params, ClientName: req.client.Name}
	if session != nil {
		page.SignedIn = true
		page.Username = session.Username
		page.CSRF = oauthCSRF(session, req.client.ID)
	}
	if r.Method == http.MethodGet {
		writeAuthorizeHTML(w, http.StatusOK, authorizeTemplate, page)
		return nil
	}

	if values.Get("decision") != "approve" {
		a.redirectAuthorize(w, r, req.params, map[string]string{"error": "access_denied", "error_description": "the user denied the request"})
		return nil
	}
	var userID string
	if username := values.Get("username"); username != "" {
		password := values.Get("password")
		normalized := auth.NormalizeUsername(username)
		if ok, retry := a.checkLoginLimit(ip, normalized); !ok {
			rateLimited(w, retry, "too many login attempts; try again later")
			return nil
		}
		user, err := a.verifyCredentials(r.Context(), username, password, ip)
		if err != nil {
			status, msg := errorFrom(err)
			if status >= 500 {
				return err
			}
			page.SignedIn = false
			page.Error = msg
			writeAuthorizeHTML(w, status, authorizeTemplate, page)
			return nil
		}
		userID = user.ID
	} else if session != nil && subtle.ConstantTimeCompare([]byte(values.Get("csrf")), []byte(page.CSRF)) == 1 {
		userID = session.UserID
	} else {
		page.Error = "Sign in to continue."
		page.SignedIn = false
		writeAuthorizeHTML(w, http.StatusUnauthorized, authorizeTemplate, page)
		return nil
	}
	if req.client.UserID != nil && *req.client.UserID != userID {
		writeAuthorizeHTML(w, http.StatusForbidden, authorizeErrorTemplate, "This client belongs to a different account.")
		return nil
	}
	code, err := auth.RandomToken(32)
	if err != nil {
		return err
	}
	now := time.Now()
	if _, err := a.Store.Pool.Exec(r.Context(), `DELETE FROM oauth_codes WHERE expires_at < $1`, now.UnixMilli()); err != nil {
		return err
	}
	if _, err := a.Store.Pool.Exec(r.Context(), `INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6)`, auth.HashToken(code), req.client.ID, userID, req.params.RedirectURI,
		req.params.CodeChallenge, now.Add(oauthCodeTTL).UnixMilli()); err != nil {
		return err
	}
	a.redirectAuthorize(w, r, req.params, map[string]string{"code": code})
	return nil
}

// ---- token endpoint ----

func (a *App) authenticateOAuthClient(r *http.Request) (*oauthClient, *oauthError) {
	clientID := r.PostForm.Get("client_id")
	secret := r.PostForm.Get("client_secret")
	if id, pw, ok := r.BasicAuth(); ok {
		if u, err := url.QueryUnescape(id); err == nil {
			id = u
		}
		if u, err := url.QueryUnescape(pw); err == nil {
			pw = u
		}
		if clientID != "" && clientID != id {
			return nil, oauthErr(http.StatusBadRequest, "invalid_request", "client_id mismatch")
		}
		clientID, secret = id, pw
	}
	if clientID == "" {
		return nil, oauthErr(http.StatusUnauthorized, "invalid_client", "client authentication required")
	}
	client, err := a.loadOAuthClient(r.Context(), clientID)
	if err != nil {
		return nil, oauthErr(http.StatusInternalServerError, "server_error", "internal error")
	}
	if client == nil {
		return nil, oauthErr(http.StatusUnauthorized, "invalid_client", "unknown client")
	}
	if client.SecretHash != nil {
		if secret == "" || subtle.ConstantTimeCompare([]byte(auth.HashToken(secret)), []byte(*client.SecretHash)) != 1 {
			return nil, oauthErr(http.StatusUnauthorized, "invalid_client", "invalid client credentials")
		}
	}
	return client, nil
}

func (a *App) handleOAuthToken(w http.ResponseWriter, r *http.Request, ip string) error {
	if err := methodNotAllowed(r, http.MethodPost); err != nil {
		return err
	}
	if allowed, retry := a.Limiter.Allow("oauth-token:"+ip, oauthTokenLimit, oauthTokenWindow); !allowed {
		rateLimited(w, retry, "too many requests")
		return nil
	}
	r.Body = http.MaxBytesReader(w, r.Body, oauthMaxBodyBytes)
	if err := r.ParseForm(); err != nil {
		writeOAuthError(w, oauthErr(http.StatusBadRequest, "invalid_request", "invalid form body"))
		return nil
	}
	client, oerr := a.authenticateOAuthClient(r)
	if oerr != nil {
		writeOAuthError(w, oerr)
		return nil
	}
	var resp map[string]any
	switch r.PostForm.Get("grant_type") {
	case "authorization_code":
		resp, oerr = a.exchangeAuthorizationCode(r, client)
	case "refresh_token":
		resp, oerr = a.exchangeRefreshToken(r, client)
	default:
		oerr = oauthErr(http.StatusBadRequest, "unsupported_grant_type", "grant_type must be authorization_code or refresh_token")
	}
	if oerr != nil {
		writeOAuthError(w, oerr)
		return nil
	}
	writeOAuthJSON(w, http.StatusOK, resp)
	return nil
}

func pkceChallenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func (a *App) exchangeAuthorizationCode(r *http.Request, client *oauthClient) (map[string]any, *oauthError) {
	code := r.PostForm.Get("code")
	verifier := r.PostForm.Get("code_verifier")
	if code == "" || len(code) > 512 {
		return nil, oauthErr(http.StatusBadRequest, "invalid_request", "code is required")
	}
	if len(verifier) < 43 || len(verifier) > 128 {
		return nil, oauthErr(http.StatusBadRequest, "invalid_request", "code_verifier must be 43-128 characters")
	}
	var codeClient, userID, redirectURI, challenge string
	var expiresAt int64
	err := a.Store.Pool.QueryRow(r.Context(), `DELETE FROM oauth_codes WHERE code_hash = $1
		RETURNING client_id, user_id, redirect_uri, code_challenge, expires_at`, auth.HashToken(code)).
		Scan(&codeClient, &userID, &redirectURI, &challenge, &expiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, oauthErr(http.StatusBadRequest, "invalid_grant", "invalid or expired authorization code")
	}
	if err != nil {
		return nil, oauthErr(http.StatusInternalServerError, "server_error", "internal error")
	}
	if codeClient != client.ID || expiresAt < time.Now().UnixMilli() {
		return nil, oauthErr(http.StatusBadRequest, "invalid_grant", "invalid or expired authorization code")
	}
	if r.PostForm.Get("redirect_uri") != redirectURI {
		return nil, oauthErr(http.StatusBadRequest, "invalid_grant", "redirect_uri does not match the authorization request")
	}
	if subtle.ConstantTimeCompare([]byte(pkceChallenge(verifier)), []byte(challenge)) != 1 {
		return nil, oauthErr(http.StatusBadRequest, "invalid_grant", "PKCE verification failed")
	}
	return a.issueOAuthTokens(r.Context(), client, userID)
}

func (a *App) exchangeRefreshToken(r *http.Request, client *oauthClient) (map[string]any, *oauthError) {
	refresh := r.PostForm.Get("refresh_token")
	if refresh == "" || len(refresh) > 512 {
		return nil, oauthErr(http.StatusBadRequest, "invalid_request", "refresh_token is required")
	}
	hash := auth.HashToken(refresh)
	now := time.Now().UnixMilli()
	var userID string
	err := a.Store.Pool.QueryRow(r.Context(), `UPDATE oauth_refresh_tokens SET used_at = $1
		WHERE token_hash = $2 AND client_id = $3 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $1
		RETURNING user_id`, now, hash, client.ID).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		// A rotated refresh token being replayed indicates theft: revoke everything for that grant.
		var reusedUser string
		lookup := a.Store.Pool.QueryRow(r.Context(),
			`SELECT user_id FROM oauth_refresh_tokens WHERE token_hash = $1 AND client_id = $2 AND used_at IS NOT NULL`, hash, client.ID).
			Scan(&reusedUser)
		if lookup == nil {
			_ = a.revokeOAuthClientTokens(r.Context(), client.ID, reusedUser, now)
		}
		return nil, oauthErr(http.StatusBadRequest, "invalid_grant", "invalid or expired refresh token")
	}
	if err != nil {
		return nil, oauthErr(http.StatusInternalServerError, "server_error", "internal error")
	}
	return a.issueOAuthTokens(r.Context(), client, userID)
}

func (a *App) issueOAuthTokens(ctx context.Context, client *oauthClient, userID string) (map[string]any, *oauthError) {
	serverErr := oauthErr(http.StatusInternalServerError, "server_error", "internal error")
	if client.UserID != nil && *client.UserID != userID {
		return nil, oauthErr(http.StatusBadRequest, "invalid_grant", "client does not belong to this account")
	}
	var active bool
	if err := a.Store.Pool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM users WHERE id = $1 AND disabled_at IS NULL)", userID).Scan(&active); err != nil {
		return nil, serverErr
	}
	if !active {
		return nil, oauthErr(http.StatusBadRequest, "invalid_grant", "account is unavailable")
	}
	access, err := auth.NewMcpToken()
	if err != nil {
		return nil, serverErr
	}
	refresh, err := auth.RandomToken(32)
	if err != nil {
		return nil, serverErr
	}
	refresh = "aur_" + refresh
	tokenID, err := auth.RandomID("mt_", 8)
	if err != nil {
		return nil, serverErr
	}
	now := time.Now()
	nowMs := now.UnixMilli()
	err = a.Store.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM mcp_tokens WHERE oauth_client_id IS NOT NULL AND expires_at < $1`, nowMs-int64(24*time.Hour/time.Millisecond)); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM oauth_refresh_tokens WHERE expires_at < $1`, nowMs); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO mcp_tokens (id, user_id, name, token_hash, created_at, expires_at, oauth_client_id)
			VALUES ($1, $2, $3, $4, $5, $6, $7)`, tokenID, userID, truncateString("OAuth: "+client.Name, 120), auth.HashToken(access),
			nowMs, now.Add(oauthAccessTTL).UnixMilli(), client.ID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO oauth_refresh_tokens (token_hash, client_id, user_id, created_at, expires_at)
			VALUES ($1, $2, $3, $4, $5)`, auth.HashToken(refresh), client.ID, userID, nowMs, now.Add(oauthRefreshTTL).UnixMilli())
		return err
	})
	if err != nil {
		return nil, serverErr
	}
	return map[string]any{
		"access_token":  access,
		"token_type":    "Bearer",
		"expires_in":    int(oauthAccessTTL.Seconds()),
		"refresh_token": refresh,
		"scope":         oauthScope,
	}, nil
}

func (a *App) routeOAuth(w http.ResponseWriter, r *http.Request, seg []string, ip string) error {
	if len(seg) != 3 {
		return httpErr(http.StatusNotFound, "not found")
	}
	switch seg[2] {
	case "authorize":
		return a.handleOAuthAuthorize(w, r, ip)
	case "token":
		return a.handleOAuthToken(w, r, ip)
	case "register":
		return a.handleOAuthRegister(w, r, ip)
	default:
		return httpErr(http.StatusNotFound, "not found")
	}
}
