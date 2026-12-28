package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"au-outline-sync/internal/config"
)

const (
	maxJSONBytes = 64 * 1024
	maxSafeInt   = int64(9007199254740991) // JS Number.MAX_SAFE_INTEGER
	hashWait     = 5 * time.Second
)

var digitsRE = regexp.MustCompile(`^\d+$`)

type HTTPError struct {
	Status  int
	Message string
}

func (e *HTTPError) Error() string { return e.Message }

func httpErr(status int, message string) error {
	return &HTTPError{Status: status, Message: message}
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	data, err := json.Marshal(body)
	if err != nil {
		status = http.StatusInternalServerError
		data = []byte(`{"error":"internal error"}`)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

func writeEmpty(w http.ResponseWriter, status int) {
	w.WriteHeader(status)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func errorFrom(err error) (int, string) {
	var he *HTTPError
	if errors.As(err, &he) {
		return he.Status, he.Message
	}
	if errors.Is(err, errServerBusy) {
		return http.StatusTooManyRequests, "server busy"
	}
	return http.StatusInternalServerError, "internal error"
}

// readJSONObject reads a bounded JSON object body (empty body => empty object).
func readJSONObject(r *http.Request) (map[string]any, error) {
	if r.ContentLength > maxJSONBytes {
		return nil, httpErr(http.StatusRequestEntityTooLarge, "request body is too large")
	}
	data, err := io.ReadAll(io.LimitReader(r.Body, maxJSONBytes+1))
	if err != nil {
		return nil, httpErr(http.StatusBadRequest, "invalid request body")
	}
	if len(data) > maxJSONBytes {
		return nil, httpErr(http.StatusRequestEntityTooLarge, "request body is too large")
	}
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return map[string]any{}, nil
	}
	if trimmed[0] != '{' {
		return nil, httpErr(http.StatusBadRequest, "JSON body must be an object")
	}
	var body map[string]any
	if err := json.Unmarshal(trimmed, &body); err != nil {
		return nil, httpErr(http.StatusBadRequest, "invalid JSON body")
	}
	if body == nil {
		return nil, httpErr(http.StatusBadRequest, "JSON body must be an object")
	}
	return body, nil
}

func stringValue(body map[string]any, name string) (string, bool) {
	v, ok := body[name]
	if !ok {
		return "", false
	}
	s, ok := v.(string)
	return s, ok
}

func requiredString(body map[string]any, name string, maxLen int) (string, error) {
	s, ok := stringValue(body, name)
	if !ok || s == "" || len(s) > maxLen {
		return "", httpErr(http.StatusBadRequest, name+" is required")
	}
	return s, nil
}

func optionalString(body map[string]any, name string, maxLen int) string {
	s, ok := stringValue(body, name)
	if !ok || s == "" {
		return ""
	}
	return truncateString(s, maxLen)
}

func truncateString(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	r := []rune(s)
	if len(r) <= maxRunes {
		return s
	}
	return string(r[:maxRunes])
}

func parseNonNegative(raw string, fallback int64) (int64, error) {
	if raw == "" {
		return fallback, nil
	}
	if !digitsRE.MatchString(raw) {
		return 0, httpErr(http.StatusBadRequest, "value must be a non-negative integer")
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || v < 0 || v > maxSafeInt {
		return 0, httpErr(http.StatusBadRequest, "value is out of range")
	}
	return v, nil
}

func parsePositive(raw string) (int64, error) {
	if !digitsRE.MatchString(raw) {
		return 0, httpErr(http.StatusBadRequest, "value must be a positive integer")
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || v < 1 || v > maxSafeInt {
		return 0, httpErr(http.StatusBadRequest, "value is out of range")
	}
	return v, nil
}

// ---- client IP / scheme / origin ----

func clientIP(r *http.Request, trustProxy bool) string {
	if trustProxy {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			first := strings.TrimSpace(strings.Split(xff, ",")[0])
			if first != "" && net.ParseIP(first) != nil {
				return first
			}
		}
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil && host != "" {
		return host
	}
	return r.RemoteAddr
}

func forwardedProto(r *http.Request) string {
	xfp := strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Proto"), ",")[0])
	return strings.ToLower(xfp)
}

func requestScheme(r *http.Request, cfg config.Config) string {
	if cfg.PublicURL != "" {
		if u, err := url.Parse(cfg.PublicURL); err == nil && u.Scheme != "" {
			return strings.ToLower(u.Scheme)
		}
	}
	if cfg.TrustProxy {
		if proto := forwardedProto(r); proto == "http" || proto == "https" {
			return proto
		}
	}
	if r.TLS != nil {
		return "https"
	}
	return "http"
}

func requestIsHTTPS(r *http.Request, cfg config.Config) bool {
	if strings.HasPrefix(strings.ToLower(cfg.PublicURL), "https://") {
		return true
	}
	if cfg.TrustProxy && forwardedProto(r) == "https" {
		return true
	}
	return r.TLS != nil
}

func requestOrigin(r *http.Request, cfg config.Config) string {
	host := r.Host
	if host == "" {
		return ""
	}
	return requestScheme(r, cfg) + "://" + host
}

func allowedOrigin(r *http.Request, cfg config.Config) string {
	if origin := cfg.PublicOrigin(); origin != "" {
		return origin
	}
	return requestOrigin(r, cfg)
}

// originAllowed enforces that a present Origin header matches the allowed origin.
func originAllowed(r *http.Request, cfg config.Config) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	return origin == allowedOrigin(r, cfg)
}

// ---- rate limit responses ----

func retryAfterSeconds(d time.Duration) string {
	secs := int(math.Ceil(d.Seconds()))
	if secs < 1 {
		secs = 1
	}
	return strconv.Itoa(secs)
}

func rateLimited(w http.ResponseWriter, retry time.Duration, message string) {
	w.Header().Set("Retry-After", retryAfterSeconds(retry))
	writeError(w, http.StatusTooManyRequests, message)
}

// ---- password hash concurrency gate ----

var errServerBusy = errors.New("server busy")

type hashGate struct {
	sem chan struct{}
}

func newHashGate(max int) *hashGate {
	return &hashGate{sem: make(chan struct{}, max)}
}

func (g *hashGate) run(fn func()) error {
	timer := time.NewTimer(hashWait)
	defer timer.Stop()
	select {
	case g.sem <- struct{}{}:
		defer func() { <-g.sem }()
		fn()
		return nil
	case <-timer.C:
		return errServerBusy
	}
}

// ---- security headers ----

func applySecurityHeaders(w http.ResponseWriter, r *http.Request, cfg config.Config) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
	if requestIsHTTPS(r, cfg) {
		h.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
	}
}
