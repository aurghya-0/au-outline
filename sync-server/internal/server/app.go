package server

import (
	"context"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"au-outline-sync/internal/blobs"
	"au-outline-sync/internal/config"
	"au-outline-sync/internal/ratelimit"
	"au-outline-sync/internal/store"
)

const (
	globalRateLimit  = 3000
	globalRateWindow = time.Minute
)

type App struct {
	Store   *store.Store
	Blobs   *blobs.Store
	Config  config.Config
	Limiter *ratelimit.Limiter
	gate    *hashGate
	testMu  sync.RWMutex
	waiters *waitBroker
	live    *liveHub
	mcp     *mcpHub
}

func New(s *store.Store, b *blobs.Store, cfg config.Config) *App {
	if cfg.WebDir == "" {
		cfg.WebDir = "./dist-web"
	}
	return &App{
		Store:   s,
		Blobs:   b,
		Config:  cfg,
		Limiter: ratelimit.New(),
		gate:    newHashGate(2),
		waiters: newWaitBroker(),
		live:    newLiveHub(),
		mcp:     newMcpHub(),
	}
}

func (a *App) Handler() http.Handler { return a }

func isMutating(method string) bool {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return false
	}
	return true
}

func (a *App) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	applySecurityHeaders(w, r, a.Config)
	path := r.URL.Path
	if path == "/__reset" || path == "/__dump" {
		if !a.Config.TestMode {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		if path == "/__reset" {
			a.testMu.Lock()
			defer a.testMu.Unlock()
		} else {
			a.testMu.RLock()
			defer a.testMu.RUnlock()
		}
		a.serveTestRoute(w, r)
		return
	}
	if path == "/api" || strings.HasPrefix(path, "/api/") {
		if a.Config.TestMode && !isLiveWebSocketPath(path) && !isMcpHostWebSocketPath(path) {
			a.testMu.RLock()
			defer a.testMu.RUnlock()
		}
		a.serveAPI(w, r)
		return
	}
	if isWellKnownOAuthPath(path) {
		a.serveWellKnown(w, r)
		return
	}
	a.serveStatic(w, r)
}

func (a *App) serveAPI(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r, a.Config.TrustProxy)
	if allowed, retry := a.Limiter.Allow("global:"+ip, globalRateLimit, globalRateWindow); !allowed {
		rateLimited(w, retry, "too many requests")
		return
	}
	if isMutating(r.Method) && !originAllowed(r, a.Config) {
		writeError(w, http.StatusForbidden, "origin not allowed")
		return
	}
	if err := a.routeAPI(w, r, ip); err != nil {
		status, msg := errorFrom(err)
		if status >= 500 {
			log.Printf("[sync-server] %s %s: %v", r.Method, r.URL.Path, err)
		}
		writeError(w, status, msg)
	}
}

func apiSegments(r *http.Request) ([]string, error) {
	raw := strings.Trim(r.URL.EscapedPath(), "/")
	if raw == "" {
		return nil, nil
	}
	parts := strings.Split(raw, "/")
	out := make([]string, len(parts))
	for i, p := range parts {
		decoded, err := url.PathUnescape(p)
		if err != nil {
			return nil, httpErr(http.StatusBadRequest, "invalid path encoding")
		}
		out[i] = decoded
	}
	return out, nil
}

func methodNotAllowed(r *http.Request, allowed ...string) error {
	for _, m := range allowed {
		if r.Method == m {
			return nil
		}
	}
	return httpErr(http.StatusMethodNotAllowed, "method not allowed")
}

func (a *App) routeAPI(w http.ResponseWriter, r *http.Request, ip string) error {
	seg, err := apiSegments(r)
	if err != nil {
		return err
	}
	if len(seg) < 2 || seg[0] != "api" {
		return httpErr(http.StatusNotFound, "not found")
	}
	switch seg[1] {
	case "health":
		if len(seg) != 2 {
			return httpErr(http.StatusNotFound, "not found")
		}
		if err := methodNotAllowed(r, http.MethodGet); err != nil {
			return err
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		if err := a.Store.Ping(ctx); err != nil {
			return err
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return nil
	case "config":
		if len(seg) != 2 {
			return httpErr(http.StatusNotFound, "not found")
		}
		if err := methodNotAllowed(r, http.MethodGet); err != nil {
			return err
		}
		writeJSON(w, http.StatusOK, map[string]bool{"signupEnabled": a.Config.SignupEnabled})
		return nil
	case "auth":
		return a.routeAuth(w, r, seg, ip)
	case "mcp":
		return a.routeMcp(w, r, seg)
	case "oauth":
		return a.routeOAuth(w, r, seg, ip)
	case "public":
		return a.routePublic(w, r, seg)
	case "people":
		auth, err := a.requireAuth(r)
		if err != nil {
			return err
		}
		return a.routePeople(w, r, seg, auth)
	case "devices":
		auth, err := a.requireSession(r)
		if err != nil {
			return err
		}
		return a.routeDevices(w, r, seg, auth)
	case "account":
		auth, err := a.requireSession(r)
		if err != nil {
			return err
		}
		return a.routeAccount(w, r, seg, auth, ip)
	case "admin":
		return a.routeAdmin(w, r, seg, ip)
	case "outlines":
		if len(seg) == 4 && seg[3] == "live" {
			return a.handleLiveWebSocket(w, r, seg[2])
		}
		auth, err := a.requireAuth(r)
		if err != nil {
			return err
		}
		return a.routeOutlines(w, r, seg, auth)
	default:
		return httpErr(http.StatusNotFound, "not found")
	}
}

func isLiveWebSocketPath(path string) bool {
	return strings.HasPrefix(path, "/api/outlines/") && strings.HasSuffix(path, "/live")
}

func isMcpHostWebSocketPath(path string) bool {
	return path == "/api/mcp/host"
}

// EnsureTestUser seeds tester/test-password when test mode starts against an empty DB.
func (a *App) EnsureTestUser(ctx context.Context) error {
	var count int64
	if err := a.Store.Pool.QueryRow(ctx, "SELECT COUNT(*) FROM users").Scan(&count); err != nil {
		return err
	}
	if count > 0 {
		return nil
	}
	return a.seedTestUser(ctx)
}
