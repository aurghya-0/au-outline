package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
)

const (
	SessionCookieName = "au_session"
	DeviceTokenPrefix = "auo_"
	McpTokenPrefix    = "aum_"
	UsernameMaxLen    = 64
	PasswordMaxLen    = 512
)

var (
	UsernameRE         = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)
	ErrInvalidUsername = errors.New("username must be 1-64 letters, digits, dot, underscore or hyphen")
)

func NormalizeUsername(value string) string {
	return strings.ToLower(strings.TrimSpace(value))
}

// ValidateUsername normalizes and validates a username against the existing rules.
func ValidateUsername(value string) (string, error) {
	normalized := NormalizeUsername(value)
	if !UsernameRE.MatchString(normalized) {
		return "", ErrInvalidUsername
	}
	return normalized, nil
}

// RandomToken returns n random bytes encoded as unpadded base64url.
func RandomToken(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// NewSessionToken returns a 32-byte base64url token.
func NewSessionToken() (string, error) { return RandomToken(32) }

// NewDeviceToken returns an "auo_" prefixed 32-byte base64url token.
func NewDeviceToken() (string, error) {
	token, err := RandomToken(32)
	if err != nil {
		return "", err
	}
	return DeviceTokenPrefix + token, nil
}

// NewMcpToken returns an "aum_" prefixed 32-byte base64url token for online MCP clients.
func NewMcpToken() (string, error) {
	token, err := RandomToken(32)
	if err != nil {
		return "", err
	}
	return McpTokenPrefix + token, nil
}

// HashToken returns the hex sha256 of a token; only this value is stored in Postgres.
func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// RandomID returns prefix + hex encoded random bytes for user/device ids.
func RandomID(prefix string, nbytes int) (string, error) {
	b := make([]byte, nbytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return prefix + hex.EncodeToString(b), nil
}

// AuthCookie builds the Set-Cookie value for a web session.
func AuthCookie(token string, secure bool) string {
	cookie := SessionCookieName + "=" + token + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + strconv.FormatInt(SessionTTLSeconds(), 10)
	if secure {
		cookie += "; Secure"
	}
	return cookie
}

// ClearAuthCookie builds an expired Set-Cookie value.
func ClearAuthCookie(secure bool) string {
	cookie := SessionCookieName + "=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"
	if secure {
		cookie += "; Secure"
	}
	return cookie
}

func SessionTTLSeconds() int64 { return 30 * 24 * 60 * 60 }

// ParseCookie extracts a named cookie value from a Cookie header.
func ParseCookie(header, name string) string {
	if header == "" {
		return ""
	}
	for _, part := range strings.Split(header, ";") {
		part = strings.TrimSpace(part)
		idx := strings.IndexByte(part, '=')
		if idx < 0 {
			continue
		}
		if strings.TrimSpace(part[:idx]) != name {
			continue
		}
		value := strings.TrimSpace(part[idx+1:])
		if decoded, err := urlQueryUnescape(value); err == nil {
			return decoded
		}
		return ""
	}
	return ""
}

// SessionCookieFromRequest reads the session cookie from an HTTP request.
func SessionCookieFromRequest(r *http.Request) string {
	return ParseCookie(r.Header.Get("Cookie"), SessionCookieName)
}

// BearerToken extracts a Bearer token, returning ok=false when no Authorization header is present.
func BearerToken(r *http.Request) (token string, present bool) {
	header := strings.TrimSpace(r.Header.Get("Authorization"))
	if header == "" {
		return "", false
	}
	if len(header) < 7 || !strings.EqualFold(header[:7], "bearer ") {
		return "", true
	}
	return strings.TrimSpace(header[7:]), true
}

func urlQueryUnescape(s string) (string, error) {
	// Cookie values are usually plain tokens; only decode percent escapes when present.
	if !strings.ContainsRune(s, '%') {
		return s, nil
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] != '%' {
			b.WriteByte(s[i])
			continue
		}
		if i+2 >= len(s) {
			return "", errors.New("bad escape")
		}
		hi, ok1 := fromHex(s[i+1])
		lo, ok2 := fromHex(s[i+2])
		if !ok1 || !ok2 {
			return "", errors.New("bad escape")
		}
		b.WriteByte(hi<<4 | lo)
		i += 2
	}
	return b.String(), nil
}

func fromHex(c byte) (byte, bool) {
	switch {
	case c >= '0' && c <= '9':
		return c - '0', true
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10, true
	case c >= 'A' && c <= 'F':
		return c - 'A' + 10, true
	}
	return 0, false
}
