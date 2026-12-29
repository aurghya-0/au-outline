package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"au-outline-sync/internal/auth"
	"au-outline-sync/internal/blobs"
	"au-outline-sync/internal/config"
	"au-outline-sync/internal/store"

	"golang.org/x/crypto/scrypt"
)

const testOrigin = "http://localhost:4173"

func setupIntegration(t *testing.T, mutate func(*config.Config)) (*App, *httptest.Server) {
	t.Helper()
	dbURL := os.Getenv("TEST_DATABASE_URL")
	if dbURL == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping Postgres integration tests")
	}
	ctx := context.Background()
	s, err := store.Open(ctx, dbURL)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if _, err := s.Migrate(ctx); err != nil {
		s.Close()
		t.Fatalf("migrate: %v", err)
	}
	if _, err := s.Pool.Exec(ctx, "TRUNCATE users CASCADE"); err != nil {
		s.Close()
		t.Fatalf("truncate: %v", err)
	}
	dir := t.TempDir()
	cfg := config.Config{
		DatabaseURL:      dbURL,
		DataDir:          dir,
		WebDir:           filepath.Join(dir, "web"),
		PublicURL:        testOrigin,
		SignupEnabled:    true,
		QuotaBytes:       config.DefaultQuotaBytes,
		MaxUpdateBytes:   config.DefaultMaxUpdateBytes,
		MaxSnapshotBytes: config.DefaultMaxSnapshotBytes,
		TombstoneDays:    30,
		TestMode:         true,
	}
	if mutate != nil {
		mutate(&cfg)
	}
	app := New(s, blobs.New(cfg.DataDir), cfg)
	ts := httptest.NewServer(app)
	t.Cleanup(func() {
		ts.Close()
		s.Close()
	})
	return app, ts
}

type httpResult struct {
	Status int
	Header http.Header
	Body   []byte
}

func doReq(t *testing.T, method, url string, body []byte, headers map[string]string) httpResult {
	t.Helper()
	req, err := http.NewRequest(method, url, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return httpResult{Status: resp.StatusCode, Header: resp.Header, Body: data}
}

func withHeaders(base map[string]string, extra ...string) map[string]string {
	out := make(map[string]string, len(base)+len(extra)/2)
	for k, v := range base {
		out[k] = v
	}
	for i := 0; i+1 < len(extra); i += 2 {
		out[extra[i]] = extra[i+1]
	}
	return out
}

func doJSON(t *testing.T, method, url string, payload any, headers map[string]string) httpResult {
	t.Helper()
	var body []byte
	if payload != nil {
		var err error
		body, err = json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
	}
	h := withHeaders(headers, "Content-Type", "application/json")
	return doReq(t, method, url, body, h)
}

func decodeMap(t *testing.T, res httpResult) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(res.Body, &m); err != nil {
		t.Fatalf("decode JSON from status %d body %q: %v", res.Status, string(res.Body), err)
	}
	return m
}

func decodeSlice(t *testing.T, m map[string]any, key string) []any {
	t.Helper()
	v, ok := m[key]
	if !ok {
		t.Fatalf("missing key %q in %v", key, m)
	}
	if v == nil {
		return nil
	}
	arr, ok := v.([]any)
	if !ok {
		t.Fatalf("key %q not array: %T", key, v)
	}
	return arr
}

func numField(t *testing.T, m map[string]any, key string) int64 {
	t.Helper()
	v, ok := m[key]
	if !ok {
		t.Fatalf("missing numeric key %q in %v", key, m)
	}
	f, ok := v.(float64)
	if !ok {
		t.Fatalf("key %q not number: %T", key, v)
	}
	return int64(f)
}

func strField(t *testing.T, m map[string]any, key string) string {
	t.Helper()
	v, ok := m[key]
	if !ok {
		t.Fatalf("missing key %q in %v", key, m)
	}
	s, ok := v.(string)
	if !ok {
		t.Fatalf("key %q not string: %T", key, v)
	}
	return s
}

func sessionCookie(header http.Header) string {
	for _, sc := range header.Values("Set-Cookie") {
		first := strings.Split(sc, ";")[0]
		if strings.HasPrefix(first, "au_session=") && first != "au_session=" {
			return first
		}
	}
	return ""
}

func resetState(t *testing.T, base string) {
	t.Helper()
	res := doReq(t, http.MethodPost, base+"/__reset", nil, nil)
	if res.Status != http.StatusNoContent {
		t.Fatalf("reset status %d: %s", res.Status, res.Body)
	}
}

func login(t *testing.T, base, username, password string, headers map[string]string) (string, httpResult) {
	t.Helper()
	res := doJSON(t, http.MethodPost, base+"/api/auth/login", map[string]any{
		"username": username, "password": password,
	}, headers)
	return sessionCookie(res.Header), res
}

func mustLogin(t *testing.T, base, username, password string, headers map[string]string) string {
	t.Helper()
	cookie, res := login(t, base, username, password, headers)
	if res.Status != http.StatusOK {
		t.Fatalf("login %s failed: %d %s", username, res.Status, res.Body)
	}
	if cookie == "" {
		t.Fatal("login did not set session cookie")
	}
	return cookie
}

func signupUser(t *testing.T, base, username, password string) string {
	t.Helper()
	res := doJSON(t, http.MethodPost, base+"/api/auth/signup", map[string]any{
		"username": username, "password": password,
	}, nil)
	if res.Status != http.StatusCreated {
		t.Fatalf("signup %s failed: %d %s", username, res.Status, res.Body)
	}
	cookie := sessionCookie(res.Header)
	if cookie == "" {
		t.Fatal("signup did not set session cookie")
	}
	return cookie
}

func shaHex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func legacyScryptHash(t *testing.T, password string) string {
	t.Helper()
	salt := []byte("0123456789abcdef")
	derived, err := scrypt.Key([]byte(password), salt, 16384, 8, 1, 32)
	if err != nil {
		t.Fatal(err)
	}
	return "scrypt$16384$8$1$" + base64.RawURLEncoding.EncodeToString(salt) + "$" + base64.RawURLEncoding.EncodeToString(derived)
}

func TestIntegrationAuthSignupLoginLogoutAndDeviceToken(t *testing.T) {
	_, ts := setupIntegration(t, nil)
	base := ts.URL
	resetState(t, base)

	res := doReq(t, http.MethodGet, base+"/api/config", nil, nil)
	if res.Status != 200 {
		t.Fatalf("config status %d", res.Status)
	}
	cfg := decodeMap(t, res)
	if cfg["signupEnabled"] != true {
		t.Fatalf("signupEnabled: %v", cfg)
	}

	res = doJSON(t, http.MethodPost, base+"/api/auth/signup", map[string]any{
		"username": " Alice ", "password": "password1234",
	}, nil)
	if res.Status != http.StatusCreated {
		t.Fatalf("signup: %d %s", res.Status, res.Body)
	}
	user := decodeMap(t, res)["user"].(map[string]any)
	if strField(t, user, "username") != "alice" || strField(t, user, "id") == "" || numField(t, user, "createdAt") <= 0 {
		t.Fatalf("unexpected signup user: %v", user)
	}
	cookie := sessionCookie(res.Header)
	setCookie := res.Header.Get("Set-Cookie")
	for _, want := range []string{"HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=2592000"} {
		if !strings.Contains(setCookie, want) {
			t.Errorf("cookie missing %q: %s", want, setCookie)
		}
	}
	if strings.Contains(setCookie, "Secure") {
		t.Errorf("http public URL should not set Secure: %s", setCookie)
	}
	if _, hasToken := decodeMap(t, res)["token"]; hasToken {
		t.Error("signup must not return a device token")
	}

	// Duplicate and invalid signups.
	res = doJSON(t, http.MethodPost, base+"/api/auth/signup", map[string]any{
		"username": "ALICE", "password": "password1234",
	}, nil)
	if res.Status != http.StatusConflict || decodeMap(t, res)["error"] != "username is already taken" {
		t.Fatalf("duplicate signup: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPost, base+"/api/auth/signup", map[string]any{
		"username": "bad name", "password": "password1234",
	}, nil)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("bad username signup: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPost, base+"/api/auth/signup", map[string]any{
		"username": "shorty", "password": "short",
	}, nil)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("short password signup: %d %s", res.Status, res.Body)
	}

	// me with session.
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, map[string]string{"Cookie": cookie})
	if res.Status != 200 {
		t.Fatalf("me: %d %s", res.Status, res.Body)
	}
	me := decodeMap(t, res)
	if me["auth"] != "session" || me["deviceId"] != nil {
		t.Fatalf("unexpected me: %v", me)
	}

	// logout with session cookie.
	res = doReq(t, http.MethodPost, base+"/api/auth/logout", nil, map[string]string{"Cookie": cookie})
	if res.Status != http.StatusNoContent {
		t.Fatalf("logout: %d %s", res.Status, res.Body)
	}
	if clear := res.Header.Get("Set-Cookie"); !strings.Contains(clear, "Max-Age=0") {
		t.Fatalf("clear cookie missing Max-Age=0: %s", clear)
	}
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, map[string]string{"Cookie": cookie})
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("me after logout: %d", res.Status)
	}

	// login wrong/right.
	res = doJSON(t, http.MethodPost, base+"/api/auth/login", map[string]any{
		"username": "alice", "password": "wrong-password",
	}, nil)
	if res.Status != http.StatusUnauthorized || decodeMap(t, res)["error"] != "invalid username or password" {
		t.Fatalf("wrong login: %d %s", res.Status, res.Body)
	}
	cookie, res = login(t, base, "alice", "password1234", nil)
	if res.Status != 200 || cookie == "" {
		t.Fatalf("login: %d %s", res.Status, res.Body)
	}
	loginUser := decodeMap(t, res)["user"].(map[string]any)
	if strField(t, loginUser, "username") != "alice" || numField(t, loginUser, "createdAt") <= 0 {
		t.Fatalf("login user: %v", loginUser)
	}

	// Device token login.
	res = doJSON(t, http.MethodPost, base+"/api/auth/device-token", map[string]any{
		"username": "alice", "password": "wrong-password",
	}, nil)
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("device wrong password: %d", res.Status)
	}
	res = doJSON(t, http.MethodPost, base+"/api/auth/device-token", map[string]any{
		"username": "alice", "password": "password1234", "deviceName": "Phone",
	}, nil)
	if res.Status != http.StatusCreated {
		t.Fatalf("device token: %d %s", res.Status, res.Body)
	}
	if res.Header.Get("Set-Cookie") != "" {
		t.Fatal("device-token login must not set a cookie")
	}
	body := decodeMap(t, res)
	token := strField(t, body, "token")
	if !strings.HasPrefix(token, "auo_") {
		t.Fatalf("device token prefix: %q", token)
	}
	device := body["device"].(map[string]any)
	deviceID := strField(t, device, "id")
	if strField(t, device, "name") != "Phone" || device["lastSeenAt"] != nil || device["revokedAt"] != nil {
		t.Fatalf("unexpected device: %v", device)
	}

	// Bearer me and web-session-only guard.
	bearerHeaders := map[string]string{"Authorization": "Bearer " + token}
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, bearerHeaders)
	if res.Status != 200 {
		t.Fatalf("bearer me: %d %s", res.Status, res.Body)
	}
	me = decodeMap(t, res)
	if me["auth"] != "device" || me["deviceId"] != deviceID {
		t.Fatalf("unexpected device me: %v", me)
	}
	for _, tc := range []struct {
		method, path string
		body         any
	}{
		{http.MethodGet, "/api/devices", nil},
		{http.MethodPost, "/api/devices", map[string]any{"name": "X"}},
		{http.MethodDelete, "/api/devices/" + deviceID, nil},
	} {
		res = doJSON(t, tc.method, base+tc.path, tc.body, bearerHeaders)
		if res.Status != http.StatusForbidden || decodeMap(t, res)["error"] != "web session required" {
			t.Fatalf("bearer %s %s: %d %s", tc.method, tc.path, res.Status, res.Body)
		}
	}

	// Bearer logout revokes the device token but leaves the web session valid.
	res = doReq(t, http.MethodPost, base+"/api/auth/logout", nil, bearerHeaders)
	if res.Status != http.StatusNoContent {
		t.Fatalf("bearer logout: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, bearerHeaders)
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("revoked bearer me: %d", res.Status)
	}
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, map[string]string{"Cookie": cookie})
	if res.Status != 200 {
		t.Fatalf("web session should survive bearer logout: %d", res.Status)
	}
	res = doReq(t, http.MethodGet, base+"/api/devices", nil, map[string]string{"Cookie": cookie})
	devices := decodeSlice(t, decodeMap(t, res), "devices")
	if len(devices) != 1 || devices[0].(map[string]any)["revokedAt"] == nil {
		t.Fatalf("expected revoked device in list: %v", devices)
	}

	// Origin enforcement on mutations.
	res = doJSON(t, http.MethodPost, base+"/api/auth/login", map[string]any{
		"username": "alice", "password": "password1234",
	}, map[string]string{"Origin": "http://evil.example"})
	if res.Status != http.StatusForbidden {
		t.Fatalf("evil origin login: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPost, base+"/api/auth/login", map[string]any{
		"username": "alice", "password": "password1234",
	}, map[string]string{"Origin": testOrigin})
	if res.Status != http.StatusOK {
		t.Fatalf("allowed origin login: %d %s", res.Status, res.Body)
	}
}

func TestIntegrationLegacyScryptAndDisabledAccount(t *testing.T) {
	app, ts := setupIntegration(t, nil)
	base := ts.URL
	ctx := context.Background()
	resetState(t, base)

	legacyHash := legacyScryptHash(t, "legacy-password")
	if _, err := app.Store.Pool.Exec(ctx, `INSERT INTO users (id, username, password_hash, created_at)
		VALUES ('usr_legacy', 'legacy', $1, $2)`, legacyHash, time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	_, res := login(t, base, "legacy", "legacy-password", nil)
	if res.Status != http.StatusOK {
		t.Fatalf("legacy login: %d %s", res.Status, res.Body)
	}
	var stored string
	if err := app.Store.Pool.QueryRow(ctx, "SELECT password_hash FROM users WHERE username = 'legacy'").Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(stored, "$argon2id$") || !auth.VerifyPassword("legacy-password", stored) {
		t.Fatalf("legacy hash not upgraded: %s", stored)
	}

	if _, err := app.Store.Pool.Exec(ctx, "UPDATE users SET disabled_at = $1 WHERE username = 'legacy'", time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	res = doJSON(t, http.MethodPost, base+"/api/auth/login", map[string]any{
		"username": "legacy", "password": "legacy-password",
	}, nil)
	if res.Status != http.StatusUnauthorized || decodeMap(t, res)["error"] != "invalid username or password" {
		t.Fatalf("disabled login: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPost, base+"/api/auth/login", map[string]any{
		"username": "nobody", "password": "whatever-password",
	}, nil)
	if res.Status != http.StatusUnauthorized || decodeMap(t, res)["error"] != "invalid username or password" {
		t.Fatalf("unknown login: %d %s", res.Status, res.Body)
	}
}

func TestIntegrationSignupDisabled(t *testing.T) {
	_, ts := setupIntegration(t, func(c *config.Config) { c.SignupEnabled = false })
	base := ts.URL
	resetState(t, base)
	res := doReq(t, http.MethodGet, base+"/api/config", nil, nil)
	if decodeMap(t, res)["signupEnabled"] != false {
		t.Fatalf("config: %s", res.Body)
	}
	res = doJSON(t, http.MethodPost, base+"/api/auth/signup", map[string]any{
		"username": "newuser", "password": "password1234",
	}, nil)
	if res.Status != http.StatusForbidden || decodeMap(t, res)["error"] != "signup is disabled" {
		t.Fatalf("disabled signup: %d %s", res.Status, res.Body)
	}
	// Existing users can still log in.
	cookie := mustLogin(t, base, "tester", "test-password", nil)
	if cookie == "" {
		t.Fatal("tester login failed")
	}
}

func TestIntegrationRateLimitsAndReset(t *testing.T) {
	_, ts := setupIntegration(t, nil)
	base := ts.URL

	// Signup limit: 5 per 10min per IP.
	resetState(t, base)
	for i := range 5 {
		res := doJSON(t, http.MethodPost, base+"/api/auth/signup", map[string]any{
			"username": "signup" + string(rune('a'+i)), "password": "password1234",
		}, nil)
		if res.Status != http.StatusCreated {
			t.Fatalf("signup %d: %d %s", i, res.Status, res.Body)
		}
	}
	res := doJSON(t, http.MethodPost, base+"/api/auth/signup", map[string]any{
		"username": "signupz", "password": "password1234",
	}, nil)
	if res.Status != http.StatusTooManyRequests || res.Header.Get("Retry-After") == "" || decodeMap(t, res)["error"] == nil {
		t.Fatalf("signup limit: %d headers=%v body=%s", res.Status, res.Header, res.Body)
	}
	// Reset clears limiters and data.
	resetState(t, base)
	res = doJSON(t, http.MethodPost, base+"/api/auth/signup", map[string]any{
		"username": "signupz", "password": "password1234",
	}, nil)
	if res.Status != http.StatusCreated {
		t.Fatalf("signup after reset: %d %s", res.Status, res.Body)
	}

	// Login per IP+username limit: 10 failures then 429.
	resetState(t, base)
	for i := range 10 {
		res = doJSON(t, http.MethodPost, base+"/api/auth/login", map[string]any{
			"username": "tester", "password": "wrong-password",
		}, nil)
		if res.Status != http.StatusUnauthorized {
			t.Fatalf("login failure %d: %d %s", i, res.Status, res.Body)
		}
	}
	res = doJSON(t, http.MethodPost, base+"/api/auth/login", map[string]any{
		"username": "tester", "password": "wrong-password",
	}, nil)
	if res.Status != http.StatusTooManyRequests || res.Header.Get("Retry-After") == "" || decodeMap(t, res)["error"] == nil {
		t.Fatalf("login limit: %d headers=%v body=%s", res.Status, res.Header, res.Body)
	}
	// A different username is still allowed by the per-username bucket, but also counts against IP.
	res = doJSON(t, http.MethodPost, base+"/api/auth/login", map[string]any{
		"username": "otheruser", "password": "wrong-password",
	}, nil)
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("other username login: %d %s", res.Status, res.Body)
	}

	// Account password failure limit: 10 per 5min per IP.
	resetState(t, base)
	cookie := mustLogin(t, base, "tester", "test-password", nil)
	for i := range 10 {
		res = doJSON(t, http.MethodPost, base+"/api/account/password", map[string]any{
			"currentPassword": "wrong-password", "newPassword": "new-password-123",
		}, map[string]string{"Cookie": cookie})
		if res.Status != http.StatusForbidden {
			t.Fatalf("password failure %d: %d %s", i, res.Status, res.Body)
		}
	}
	res = doJSON(t, http.MethodPost, base+"/api/account/password", map[string]any{
		"currentPassword": "wrong-password", "newPassword": "new-password-123",
	}, map[string]string{"Cookie": cookie})
	if res.Status != http.StatusTooManyRequests || res.Header.Get("Retry-After") == "" {
		t.Fatalf("account rate limit: %d %s", res.Status, res.Body)
	}
}

func TestIntegrationLoginIPRateLimit(t *testing.T) {
	_, ts := setupIntegration(t, nil)
	base := ts.URL
	resetState(t, base)
	for i := range 30 {
		res := doJSON(t, http.MethodPost, base+"/api/auth/login", map[string]any{
			"username": "nouser" + string(rune('a'+i%26)) + string(rune('a'+i/26)),
			"password": "wrong-password",
		}, nil)
		if res.Status != http.StatusUnauthorized {
			t.Fatalf("failure %d: %d %s", i, res.Status, res.Body)
		}
	}
	res := doJSON(t, http.MethodPost, base+"/api/auth/login", map[string]any{
		"username": "another-one", "password": "wrong-password",
	}, nil)
	if res.Status != http.StatusTooManyRequests || res.Header.Get("Retry-After") == "" {
		t.Fatalf("IP login limit: %d %s", res.Status, res.Body)
	}
	// Even valid credentials are blocked while the IP bucket is exhausted.
	res = doJSON(t, http.MethodPost, base+"/api/auth/login", map[string]any{
		"username": "tester", "password": "test-password",
	}, nil)
	if res.Status != http.StatusTooManyRequests {
		t.Fatalf("IP login limit valid creds: %d %s", res.Status, res.Body)
	}
}

func TestIntegrationAccountSessionsRenameAndRevoke(t *testing.T) {
	app, ts := setupIntegration(t, func(c *config.Config) { c.TrustProxy = true })
	base := ts.URL
	ctx := context.Background()
	resetState(t, base)

	// Login A, then B slightly later with distinct UA/IP.
	_, res := login(t, base, "tester", "test-password", map[string]string{
		"User-Agent": "UA-A", "X-Forwarded-For": "203.0.113.5",
	})
	if res.Status != 200 {
		t.Fatalf("login A: %d %s", res.Status, res.Body)
	}
	cookieA := sessionCookie(res.Header)
	time.Sleep(5 * time.Millisecond)
	_, res = login(t, base, "tester", "test-password", map[string]string{
		"User-Agent": "UA-B", "X-Forwarded-For": "203.0.113.6",
	})
	if res.Status != 200 {
		t.Fatalf("login B: %d %s", res.Status, res.Body)
	}
	cookieB := sessionCookie(res.Header)
	if cookieA == "" || cookieB == "" || cookieA == cookieB {
		t.Fatal("expected two distinct session cookies")
	}
	hashA := auth.HashToken(strings.TrimPrefix(cookieA, "au_session="))
	hashB := auth.HashToken(strings.TrimPrefix(cookieB, "au_session="))

	res = doReq(t, http.MethodGet, base+"/api/account/sessions", nil, map[string]string{"Cookie": cookieA})
	if res.Status != 200 {
		t.Fatalf("sessions: %d %s", res.Status, res.Body)
	}
	sessions := decodeSlice(t, decodeMap(t, res), "sessions")
	if len(sessions) != 2 {
		t.Fatalf("expected 2 sessions, got %d: %v", len(sessions), sessions)
	}
	first := sessions[0].(map[string]any)
	second := sessions[1].(map[string]any)
	if strField(t, first, "id") != hashB || first["current"] != false {
		t.Fatalf("newest session should be B and not current: %v", first)
	}
	if strField(t, second, "id") != hashA || second["current"] != true {
		t.Fatalf("older session should be A and current: %v", second)
	}
	if second["userAgent"] != "UA-A" || second["ip"] != "203.0.113.5" {
		t.Fatalf("session A metadata: %v", second)
	}
	if first["userAgent"] != "UA-B" || first["ip"] != "203.0.113.6" {
		t.Fatalf("session B metadata: %v", first)
	}
	createdA := numField(t, second, "createdAt")
	expiresA := numField(t, second, "expiresAt")
	if expiresA-createdA != int64((30 * 24 * time.Hour).Milliseconds()) {
		t.Fatalf("session ttl: %d", expiresA-createdA)
	}

	// Rename.
	res = doJSON(t, http.MethodPatch, base+"/api/account", map[string]any{
		"username": "  RenamedUser ",
	}, map[string]string{"Cookie": cookieA})
	if res.Status != 200 {
		t.Fatalf("rename: %d %s", res.Status, res.Body)
	}
	user := decodeMap(t, res)["user"].(map[string]any)
	if strField(t, user, "username") != "renameduser" {
		t.Fatalf("renamed user: %v", user)
	}
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, map[string]string{"Cookie": cookieA})
	if decodeMap(t, res)["user"].(map[string]any)["username"] != "renameduser" {
		t.Fatalf("me after rename: %s", res.Body)
	}
	// Rename conflict.
	signupUser(t, base, "bob", "bob-password-1")
	res = doJSON(t, http.MethodPatch, base+"/api/account", map[string]any{
		"username": "BOB",
	}, map[string]string{"Cookie": cookieA})
	if res.Status != http.StatusConflict || decodeMap(t, res)["error"] != "username is already taken" {
		t.Fatalf("rename conflict: %d %s", res.Status, res.Body)
	}

	// Device bearer gets 403 on account endpoints.
	res = doJSON(t, http.MethodPost, base+"/api/auth/device-token", map[string]any{
		"username": "renameduser", "password": "test-password", "deviceName": "Desktop",
	}, nil)
	if res.Status != http.StatusCreated {
		t.Fatalf("device token: %d %s", res.Status, res.Body)
	}
	token := strField(t, decodeMap(t, res), "token")
	bearer := map[string]string{"Authorization": "Bearer " + token}
	res = doReq(t, http.MethodGet, base+"/api/account/sessions", nil, bearer)
	if res.Status != http.StatusForbidden || decodeMap(t, res)["error"] != "web session required" {
		t.Fatalf("bearer sessions: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPatch, base+"/api/account", map[string]any{"username": "x"}, bearer)
	if res.Status != http.StatusForbidden {
		t.Fatalf("bearer rename: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPost, base+"/api/account/password", map[string]any{
		"currentPassword": "test-password", "newPassword": "new-password-123",
	}, bearer)
	if res.Status != http.StatusForbidden {
		t.Fatalf("bearer password: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPost, base+"/api/account/delete", map[string]any{"password": "test-password"}, bearer)
	if res.Status != http.StatusForbidden {
		t.Fatalf("bearer delete: %d %s", res.Status, res.Body)
	}

	// Delete session B (not current) -> 204, B invalid, no clearing cookie for A.
	res = doReq(t, http.MethodDelete, base+"/api/account/sessions/"+hashB, nil, map[string]string{"Cookie": cookieA})
	if res.Status != http.StatusNoContent {
		t.Fatalf("delete session B: %d %s", res.Status, res.Body)
	}
	if res.Header.Get("Set-Cookie") != "" {
		t.Fatal("deleting another session should not clear current cookie")
	}
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, map[string]string{"Cookie": cookieB})
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("B should be revoked: %d", res.Status)
	}
	// Unknown/other user's session id -> 404.
	res = doReq(t, http.MethodDelete, base+"/api/account/sessions/"+strings.Repeat("0", 64), nil, map[string]string{"Cookie": cookieA})
	if res.Status != http.StatusNotFound {
		t.Fatalf("unknown session delete: %d", res.Status)
	}
	// Other user's session cannot be deleted.
	var bobHash string
	if err := app.Store.Pool.QueryRow(ctx, "SELECT token_hash FROM sessions WHERE user_id = (SELECT id FROM users WHERE username='bob')").Scan(&bobHash); err != nil {
		t.Fatal(err)
	}
	res = doReq(t, http.MethodDelete, base+"/api/account/sessions/"+bobHash, nil, map[string]string{"Cookie": cookieA})
	if res.Status != http.StatusNotFound {
		t.Fatalf("foreign session delete: %d", res.Status)
	}
	res = doReq(t, http.MethodGet, base+"/api/account/sessions", nil, map[string]string{"Cookie": cookieA})
	if len(decodeSlice(t, decodeMap(t, res), "sessions")) != 1 {
		t.Fatalf("expected one remaining session: %s", res.Body)
	}

	// Delete current session -> 204 + clear cookie, cookie no longer valid.
	res = doReq(t, http.MethodDelete, base+"/api/account/sessions/"+hashA, nil, map[string]string{"Cookie": cookieA})
	if res.Status != http.StatusNoContent {
		t.Fatalf("delete current session: %d %s", res.Status, res.Body)
	}
	if !strings.Contains(res.Header.Get("Set-Cookie"), "Max-Age=0") {
		t.Fatalf("current session delete should clear cookie: %s", res.Header.Get("Set-Cookie"))
	}
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, map[string]string{"Cookie": cookieA})
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("A should be invalid after self-delete: %d", res.Status)
	}
}

func TestIntegrationPasswordChangeRevokesAll(t *testing.T) {
	app, ts := setupIntegration(t, nil)
	base := ts.URL
	ctx := context.Background()
	resetState(t, base)

	cookieA := signupUser(t, base, "alice", "old-password-1")
	// Second browser session.
	time.Sleep(2 * time.Millisecond)
	cookieB := mustLogin(t, base, "alice", "old-password-1", nil)
	// Two device tokens.
	res := doJSON(t, http.MethodPost, base+"/api/auth/device-token", map[string]any{
		"username": "alice", "password": "old-password-1", "deviceName": "Laptop",
	}, nil)
	if res.Status != http.StatusCreated {
		t.Fatalf("device token: %d %s", res.Status, res.Body)
	}
	token1 := strField(t, decodeMap(t, res), "token")
	res = doJSON(t, http.MethodPost, base+"/api/auth/device-token", map[string]any{
		"username": "alice", "password": "old-password-1", "deviceName": "Phone",
	}, nil)
	token2 := strField(t, decodeMap(t, res), "token")

	// Wrong current password.
	res = doJSON(t, http.MethodPost, base+"/api/account/password", map[string]any{
		"currentPassword": "wrong-password", "newPassword": "new-password-1",
	}, map[string]string{"Cookie": cookieA})
	if res.Status != http.StatusForbidden || decodeMap(t, res)["error"] != "current password is incorrect" {
		t.Fatalf("wrong current password: %d %s", res.Status, res.Body)
	}
	// Short new password fails validation without revoking.
	res = doJSON(t, http.MethodPost, base+"/api/account/password", map[string]any{
		"currentPassword": "old-password-1", "newPassword": "short",
	}, map[string]string{"Cookie": cookieA})
	if res.Status != http.StatusBadRequest {
		t.Fatalf("short new password: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, map[string]string{"Cookie": cookieA})
	if res.Status != 200 {
		t.Fatalf("failed change should keep session: %d", res.Status)
	}

	// Successful change.
	res = doJSON(t, http.MethodPost, base+"/api/account/password", map[string]any{
		"currentPassword": "old-password-1", "newPassword": "new-password-1",
	}, map[string]string{"Cookie": cookieA, "User-Agent": "Changer/1.0"})
	if res.Status != 200 {
		t.Fatalf("password change: %d %s", res.Status, res.Body)
	}
	user := decodeMap(t, res)["user"].(map[string]any)
	if strField(t, user, "username") != "alice" {
		t.Fatalf("password change user: %v", user)
	}
	cookieNew := sessionCookie(res.Header)
	if cookieNew == "" || cookieNew == cookieA {
		t.Fatal("password change should set a fresh session cookie")
	}
	for _, c := range []string{cookieA, cookieB} {
		res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, map[string]string{"Cookie": c})
		if res.Status != http.StatusUnauthorized {
			t.Fatalf("old session should be revoked: %d", res.Status)
		}
	}
	for _, token := range []string{token1, token2} {
		res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, map[string]string{"Authorization": "Bearer " + token})
		if res.Status != http.StatusUnauthorized {
			t.Fatalf("device token should be revoked: %d", res.Status)
		}
	}
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, map[string]string{"Cookie": cookieNew})
	if res.Status != 200 {
		t.Fatalf("new session should work: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/account/sessions", nil, map[string]string{"Cookie": cookieNew})
	sessions := decodeSlice(t, decodeMap(t, res), "sessions")
	if len(sessions) != 1 || sessions[0].(map[string]any)["current"] != true || sessions[0].(map[string]any)["userAgent"] != "Changer/1.0" {
		t.Fatalf("expected exactly one new current session: %v", sessions)
	}
	// Old password fails, new password works.
	_, res = login(t, base, "alice", "old-password-1", nil)
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("old password login: %d", res.Status)
	}
	cookieExtra, res := login(t, base, "alice", "new-password-1", nil)
	if res.Status != 200 || cookieExtra == "" {
		t.Fatalf("new password login: %d %s", res.Status, res.Body)
	}
	// Verify devices all have revoked_at set.
	var unrevoked int
	if err := app.Store.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM devices d JOIN users u ON u.id = d.user_id
		WHERE u.username = 'alice' AND d.revoked_at IS NULL`).Scan(&unrevoked); err != nil {
		t.Fatal(err)
	}
	if unrevoked != 0 {
		t.Fatalf("expected all devices revoked, %d remain", unrevoked)
	}
}

func TestIntegrationAccountDeleteRemovesDataAndBlobs(t *testing.T) {
	app, ts := setupIntegration(t, nil)
	base := ts.URL
	ctx := context.Background()
	resetState(t, base)

	cookieAlice := signupUser(t, base, "alice", "alice-password-1")
	cookieBob := signupUser(t, base, "bob", "bob-password-1")

	sharedBytes := []byte("shared-bytes")
	aliceOnly := []byte("alice-only-bytes")
	res := doReq(t, http.MethodPut, base+"/api/outlines/shared/updates/dev_a/1", sharedBytes, map[string]string{"Cookie": cookieAlice})
	if res.Status != 200 {
		t.Fatalf("alice shared upload: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodPut, base+"/api/outlines/shared/updates/dev_b/1", sharedBytes, map[string]string{"Cookie": cookieBob})
	if res.Status != http.StatusNotFound {
		t.Fatalf("bob must not write another user's outline: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodPut, base+"/api/outlines/bob-outline/updates/dev_b/1", sharedBytes, map[string]string{"Cookie": cookieBob})
	if res.Status != 200 {
		t.Fatalf("bob shared upload: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodPut, base+"/api/outlines/private/updates/dev_a/1", aliceOnly, map[string]string{"Cookie": cookieAlice})
	if res.Status != 200 {
		t.Fatalf("alice private upload: %d %s", res.Status, res.Body)
	}
	sharedSHA := shaHex(sharedBytes)
	aliceSHA := shaHex(aliceOnly)
	for _, sha := range []string{sharedSHA, aliceSHA} {
		if _, err := os.Stat(mustBlobPath(t, app, sha)); err != nil {
			t.Fatalf("blob %s should exist: %v", sha, err)
		}
	}

	// Wrong password does not delete.
	res = doJSON(t, http.MethodPost, base+"/api/account/delete", map[string]any{"password": "wrong-password"}, map[string]string{"Cookie": cookieAlice})
	if res.Status != http.StatusForbidden || decodeMap(t, res)["error"] != "current password is incorrect" {
		t.Fatalf("wrong delete password: %d %s", res.Status, res.Body)
	}
	// Correct password deletes alice and her unreferenced data.
	res = doJSON(t, http.MethodPost, base+"/api/account/delete", map[string]any{"password": "alice-password-1"}, map[string]string{"Cookie": cookieAlice})
	if res.Status != http.StatusNoContent {
		t.Fatalf("account delete: %d %s", res.Status, res.Body)
	}
	if !strings.Contains(res.Header.Get("Set-Cookie"), "Max-Age=0") {
		t.Fatal("account delete should clear cookie")
	}
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, map[string]string{"Cookie": cookieAlice})
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("deleted cookie still valid: %d", res.Status)
	}
	var userCount int
	if err := app.Store.Pool.QueryRow(ctx, "SELECT COUNT(*) FROM users WHERE username = 'alice'").Scan(&userCount); err != nil {
		t.Fatal(err)
	}
	if userCount != 0 {
		t.Fatalf("alice row still exists")
	}
	if _, err := os.Stat(mustBlobPath(t, app, aliceSHA)); !os.IsNotExist(err) {
		t.Fatalf("alice-only blob should be removed, err=%v", err)
	}
	if _, err := os.Stat(mustBlobPath(t, app, sharedSHA)); err != nil {
		t.Fatalf("shared blob must remain while bob references it: %v", err)
	}
	// Bob can still read his own copy of the shared content.
	res = doReq(t, http.MethodGet, base+"/api/outlines/bob-outline/updates/1", nil, map[string]string{"Cookie": cookieBob})
	if res.Status != 200 || !bytes.Equal(res.Body, sharedBytes) {
		t.Fatalf("bob should still read his update: %d %q", res.Status, res.Body)
	}
	// Bob delete removes shared blob.
	res = doJSON(t, http.MethodPost, base+"/api/account/delete", map[string]any{"password": "bob-password-1"}, map[string]string{"Cookie": cookieBob})
	if res.Status != http.StatusNoContent {
		t.Fatalf("bob delete: %d %s", res.Status, res.Body)
	}
	if _, err := os.Stat(mustBlobPath(t, app, sharedSHA)); !os.IsNotExist(err) {
		t.Fatalf("shared blob should be removed after last reference: %v", err)
	}
}

func mustBlobPath(t *testing.T, app *App, sha string) string {
	t.Helper()
	p, err := app.Blobs.PathFor(sha)
	if err != nil {
		t.Fatal(err)
	}
	return p
}
