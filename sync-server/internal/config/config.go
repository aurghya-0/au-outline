package config

import (
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultDataDir          = "./data"
	DefaultWebDir           = "./dist-web"
	DefaultListen           = "127.0.0.1:8787"
	DefaultQuotaBytes       = int64(1073741824)
	DefaultMaxUpdateBytes   = int64(8388608)
	DefaultMaxSnapshotBytes = int64(20971520)
	DefaultTombstoneDays    = 30
	SessionTTL              = 30 * 24 * time.Hour
	CookieName              = "au_session"
)

type Config struct {
	DatabaseURL      string
	DataDir          string
	WebDir           string
	Listen           string
	PublicURL        string // trimmed, no trailing slash; empty if unset
	SignupEnabled    bool
	TrustProxy       bool
	QuotaBytes       int64
	MaxUpdateBytes   int64
	MaxSnapshotBytes int64
	TombstoneDays    int
	TLSCert          string
	TLSKey           string
	TestMode         bool
}

// FromEnv loads server configuration from environment variables.
func FromEnv() (Config, error) {
	cfg := Config{
		DatabaseURL:      strings.TrimSpace(os.Getenv("DATABASE_URL")),
		DataDir:          envOr("AU_OUTLINE_DATA_DIR", DefaultDataDir),
		WebDir:           envOr("AU_OUTLINE_WEB_DIR", DefaultWebDir),
		Listen:           envOr("AU_OUTLINE_LISTEN", DefaultListen),
		PublicURL:        strings.TrimRight(strings.TrimSpace(os.Getenv("AU_OUTLINE_PUBLIC_URL")), "/"),
		SignupEnabled:    !strings.EqualFold(strings.TrimSpace(os.Getenv("AU_OUTLINE_SIGNUP")), "closed"),
		TrustProxy:       os.Getenv("AU_OUTLINE_TRUST_PROXY") == "1" || strings.EqualFold(os.Getenv("AU_OUTLINE_TRUST_PROXY"), "true"),
		QuotaBytes:       positiveInt64(os.Getenv("AU_OUTLINE_QUOTA_BYTES"), DefaultQuotaBytes),
		MaxUpdateBytes:   positiveInt64(os.Getenv("AU_OUTLINE_MAX_UPDATE_BYTES"), DefaultMaxUpdateBytes),
		MaxSnapshotBytes: positiveInt64(os.Getenv("AU_OUTLINE_MAX_SNAPSHOT_BYTES"), DefaultMaxSnapshotBytes),
		TombstoneDays:    positiveInt(os.Getenv("AU_OUTLINE_TOMBSTONE_DAYS"), DefaultTombstoneDays),
		TLSCert:          strings.TrimSpace(os.Getenv("AU_OUTLINE_TLS_CERT")),
		TLSKey:           strings.TrimSpace(os.Getenv("AU_OUTLINE_TLS_KEY")),
		TestMode:         os.Getenv("AU_OUTLINE_TEST_MODE") == "1",
	}
	if cfg.PublicURL != "" {
		if err := ValidatePublicURL(cfg.PublicURL); err != nil {
			return Config{}, err
		}
	}
	if (cfg.TLSCert == "") != (cfg.TLSKey == "") {
		return Config{}, fmt.Errorf("AU_OUTLINE_TLS_CERT and AU_OUTLINE_TLS_KEY must both be set")
	}
	return cfg, nil
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func positiveInt64(raw string, fallback int64) int64 {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return fallback
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || v <= 0 {
		return fallback
	}
	return v
}

func positiveInt(raw string, fallback int) int {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return fallback
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v <= 0 {
		return fallback
	}
	return v
}

// ValidatePublicURL checks that a configured public URL is an absolute http(s) URL with a host and no path/query/fragment.
func ValidatePublicURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil {
		return fmt.Errorf("invalid AU_OUTLINE_PUBLIC_URL: %w", err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return fmt.Errorf("AU_OUTLINE_PUBLIC_URL must use http or https")
	}
	if u.Host == "" {
		return fmt.Errorf("AU_OUTLINE_PUBLIC_URL must include a host")
	}
	if u.Path != "" && u.Path != "/" || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return fmt.Errorf("AU_OUTLINE_PUBLIC_URL must be an origin without path, query or fragment")
	}
	return nil
}

// PublicOrigin returns the configured public origin (scheme://host), or "" if unset.
func (c Config) PublicOrigin() string {
	if c.PublicURL == "" {
		return ""
	}
	u, err := url.Parse(c.PublicURL)
	if err != nil {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

func (c Config) TombstoneRetention() time.Duration {
	days := c.TombstoneDays
	if days <= 0 {
		days = DefaultTombstoneDays
	}
	return time.Duration(days) * 24 * time.Hour
}
