package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"au-outline-sync/internal/config"
)

func TestOriginSchemeAndClientIP(t *testing.T) {
	r := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8787/api/auth/login", nil)
	r.RemoteAddr = "198.51.100.10:4567"
	r.Header.Set("X-Forwarded-For", "203.0.113.7, 10.0.0.1")
	r.Header.Set("X-Forwarded-Proto", "https")

	cfg := config.Config{}
	if got := clientIP(r, false); got != "198.51.100.10" {
		t.Fatalf("untrusted ip: %q", got)
	}
	if got := clientIP(r, true); got != "203.0.113.7" {
		t.Fatalf("trusted ip: %q", got)
	}
	if got := requestScheme(r, cfg); got != "http" {
		t.Fatalf("untrusted scheme: %q", got)
	}
	if got := requestScheme(r, config.Config{TrustProxy: true}); got != "https" {
		t.Fatalf("trusted scheme: %q", got)
	}
	if got := requestOrigin(r, config.Config{TrustProxy: true}); got != "https://127.0.0.1:8787" {
		t.Fatalf("request origin: %q", got)
	}
	if requestIsHTTPS(r, config.Config{TrustProxy: true}) != true {
		t.Fatal("trusted forwarded https should be secure")
	}

	r.Header.Set("Origin", "https://app.example.com")
	if originAllowed(r, config.Config{PublicURL: "https://sync.example.com"}) {
		t.Fatal("mismatched origin must be rejected")
	}
	if !originAllowed(r, config.Config{PublicURL: "https://app.example.com"}) {
		t.Fatal("configured public origin should be allowed")
	}
	r.Header.Del("Origin")
	if !originAllowed(r, config.Config{PublicURL: "https://sync.example.com"}) {
		t.Fatal("absent origin is allowed for non-browser clients")
	}
	// Without public URL the request origin is the allowed origin.
	r.Header.Set("Origin", "http://127.0.0.1:8787")
	if !originAllowed(r, config.Config{}) {
		t.Fatal("request origin should be allowed when public URL unset")
	}
	r.Header.Set("Origin", "http://127.0.0.1:8788")
	if originAllowed(r, config.Config{}) {
		t.Fatal("wrong request origin must be rejected")
	}
	// Public URL https implies secure cookies/HSTS scheme.
	if !requestIsHTTPS(r, config.Config{PublicURL: "https://sync.example.com"}) {
		t.Fatal("https public URL should be secure")
	}
}

func TestParseCursorsAndHelpers(t *testing.T) {
	if v, err := parseNonNegative("", 200); err != nil || v != 200 {
		t.Fatalf("fallback: %d %v", v, err)
	}
	if v, err := parseNonNegative("0", 5); err != nil || v != 0 {
		t.Fatalf("zero: %d %v", v, err)
	}
	if _, err := parseNonNegative("-1", 0); err == nil {
		t.Fatal("negative must fail")
	}
	if _, err := parseNonNegative("abc", 0); err == nil {
		t.Fatal("non-numeric must fail")
	}
	if _, err := parseNonNegative("9007199254740992", 0); err == nil {
		t.Fatal("beyond safe int must fail")
	}
	if v, err := parsePositive("3"); err != nil || v != 3 {
		t.Fatalf("positive: %d %v", v, err)
	}
	if _, err := parsePositive("0"); err == nil {
		t.Fatal("zero is not positive")
	}
	if retryAfterSeconds(1500_000_000) != "2" {
		t.Fatal("retry-after should round up")
	}
	if truncateString("abcdef", 3) != "abc" {
		t.Fatal("truncate failed")
	}
}

func TestReadJSONObject(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"username":"a"}`))
	body, err := readJSONObject(req)
	if err != nil || body["username"] != "a" {
		t.Fatalf("valid json: %v %v", body, err)
	}
	req = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(""))
	body, err = readJSONObject(req)
	if err != nil || len(body) != 0 {
		t.Fatalf("empty body: %v %v", body, err)
	}
	req = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`[1,2]`))
	if _, err := readJSONObject(req); err == nil {
		t.Fatal("array must be rejected")
	}
	req = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{bad`))
	if _, err := readJSONObject(req); err == nil {
		t.Fatal("invalid json must be rejected")
	}
	big := `{"x":"` + strings.Repeat("a", maxJSONBytes) + `"}`
	req = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(big))
	if _, err := readJSONObject(req); err == nil {
		t.Fatal("oversized body must be rejected")
	}
}

func TestResolveStaticPathSafety(t *testing.T) {
	root := t.TempDir()
	for _, tc := range []struct{ in, wantRel string }{
		{"/", "index.html"},
		{"/assets/app.js", "assets/app.js"},
		{"/some/route", "some/route"},
		{"/a/../b", ""}, // rejected
	} {
		full, rel, err := resolveStaticPath(root, tc.in)
		if tc.wantRel == "" {
			if err == nil {
				t.Errorf("expected rejection for %q, got %q", tc.in, full)
			}
			continue
		}
		if err != nil {
			t.Errorf("unexpected error for %q: %v", tc.in, err)
			continue
		}
		if rel != tc.wantRel {
			t.Errorf("rel for %q = %q want %q", tc.in, rel, tc.wantRel)
		}
		relCheck, err := filepath.Rel(root, full)
		if err != nil || strings.HasPrefix(relCheck, "..") {
			t.Errorf("path escaped root for %q: %q", tc.in, full)
		}
	}
	for _, bad := range []string{"/../secret", "/a/../../secret", "\\..\\secret", "/a\x00b", "/C:/windows", "/a/b/../c"} {
		if _, _, err := resolveStaticPath(root, bad); err == nil {
			t.Errorf("expected unsafe path rejected: %q", bad)
		}
	}
}

func TestStaticServingHeadersAndFallback(t *testing.T) {
	webDir := t.TempDir()
	mustWrite := func(rel, content string) {
		full := filepath.Join(webDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mustWrite("index.html", "<!doctype html><title>App</title>")
	mustWrite("assets/index-abc12345.js", "console.log('hi')")
	mustWrite("assets/mod.wasm", "\x00asm")
	mustWrite("favicon.ico", "ico")
	mustWrite("logo.svg", "<svg/>")
	mustWrite("manifest.json", "{}")

	cfg := config.Config{WebDir: webDir}
	app := New(nil, nil, cfg)
	srv := httptest.NewServer(app)
	defer srv.Close()

	get := func(path string) (*http.Response, string) {
		req, err := http.NewRequest(http.MethodGet, srv.URL+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var b strings.Builder
		buf := make([]byte, 32*1024)
		for {
			n, err := resp.Body.Read(buf)
			if n > 0 {
				b.Write(buf[:n])
			}
			if err != nil {
				break
			}
		}
		return resp, b.String()
	}

	resp, body := get("/")
	if resp.StatusCode != 200 || !strings.Contains(body, "<title>App</title>") {
		t.Fatalf("index: %d %q", resp.StatusCode, body)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
		t.Errorf("html content type: %q", ct)
	}
	if resp.Header.Get("Content-Security-Policy") != contentSecurityPolicy {
		t.Errorf("missing CSP: %q", resp.Header.Get("Content-Security-Policy"))
	}
	if resp.Header.Get("Cache-Control") != "no-cache" {
		t.Errorf("index cache-control: %q", resp.Header.Get("Cache-Control"))
	}
	if resp.Header.Get("X-Content-Type-Options") != "nosniff" ||
		resp.Header.Get("Referrer-Policy") != "no-referrer" ||
		resp.Header.Get("X-Frame-Options") != "DENY" ||
		resp.Header.Get("Permissions-Policy") != "camera=(), microphone=(), geolocation=()" {
		t.Errorf("missing security headers: %v", resp.Header)
	}
	if resp.Header.Get("Strict-Transport-Security") != "" {
		t.Error("HSTS must not be set on plain http")
	}

	resp, body = get("/assets/index-abc12345.js")
	if resp.StatusCode != 200 || !strings.Contains(body, "console.log") {
		t.Fatalf("asset: %d", resp.StatusCode)
	}
	if resp.Header.Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Errorf("asset cache-control: %q", resp.Header.Get("Cache-Control"))
	}
	if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, "javascript") {
		t.Errorf("js content type: %q", ct)
	}

	resp, _ = get("/some/spa/route")
	if resp.StatusCode != 200 || resp.Header.Get("Content-Security-Policy") == "" {
		t.Fatalf("SPA fallback: %d", resp.StatusCode)
	}
	resp, _ = get("/missing.js")
	if resp.StatusCode != 404 {
		t.Fatalf("missing ext should 404: %d", resp.StatusCode)
	}
	resp, _ = get("/../secret.txt")
	if resp.StatusCode == 200 {
		t.Fatal("traversal must not serve")
	}
	resp, _ = get("/assets/mod.wasm")
	if got := resp.Header.Get("Content-Type"); got != "application/wasm" {
		t.Errorf("wasm mime: %q", got)
	}
	resp, _ = get("/favicon.ico")
	if got := resp.Header.Get("Content-Type"); got != "image/x-icon" {
		t.Errorf("ico mime: %q", got)
	}
	resp, _ = get("/logo.svg")
	if got := resp.Header.Get("Content-Type"); got != "image/svg+xml" {
		t.Errorf("svg mime: %q", got)
	}
	resp, _ = get("/manifest.json")
	if got := resp.Header.Get("Content-Type"); !strings.HasPrefix(got, "application/json") {
		t.Errorf("json mime: %q", got)
	}
	resp, _ = get("/logo.svg")
	if got := resp.Header.Get("Cache-Control"); got != "no-cache" {
		t.Errorf("non-asset cache-control: %q", got)
	}
}

func TestStaticServesNoCSPOnNonHTMLAndMissingBundle(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Config{WebDir: dir}
	app := New(nil, nil, cfg)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	app.ServeHTTP(rec, req)
	if rec.Code != 404 {
		t.Fatalf("missing bundle: %d", rec.Code)
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("security headers must be on 404")
	}
}

func TestHTTPSPublicURLSecurityHeaders(t *testing.T) {
	cfg := config.Config{WebDir: t.TempDir(), PublicURL: "https://sync.example.com"}
	app := New(nil, nil, cfg)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "http://localhost/__dump", nil)
	app.ServeHTTP(rec, req)
	if rec.Code != 404 {
		t.Fatalf("test routes must not exist without test mode: %d", rec.Code)
	}
	if rec.Header().Get("Strict-Transport-Security") == "" {
		t.Fatal("HSTS expected when public URL is https")
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body["error"] == nil {
		t.Fatalf("JSON error body expected: %s", rec.Body.String())
	}
}
