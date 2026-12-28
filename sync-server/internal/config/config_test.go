package config

import (
	"testing"
	"time"
)

func TestValidatePublicURL(t *testing.T) {
	for _, ok := range []string{"http://localhost:8787", "https://sync.example.com", "https://sync.example.com/"} {
		if err := ValidatePublicURL(ok); err != nil {
			t.Errorf("expected valid %q: %v", ok, err)
		}
	}
	for _, bad := range []string{
		"",
		"ftp://example.com",
		"example.com",
		"https://",
		"https://example.com/api",
		"https://example.com?x=1",
		"https://example.com#frag",
		"https://user:pass@example.com",
	} {
		if err := ValidatePublicURL(bad); err == nil {
			t.Errorf("expected invalid public URL %q", bad)
		}
	}
}

func TestFromEnvDefaultsAndOverrides(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://x")
	t.Setenv("AU_OUTLINE_DATA_DIR", "")
	t.Setenv("AU_OUTLINE_WEB_DIR", "")
	t.Setenv("AU_OUTLINE_LISTEN", "")
	t.Setenv("AU_OUTLINE_PUBLIC_URL", "")
	t.Setenv("AU_OUTLINE_SIGNUP", "")
	t.Setenv("AU_OUTLINE_TRUST_PROXY", "")
	t.Setenv("AU_OUTLINE_QUOTA_BYTES", "")
	t.Setenv("AU_OUTLINE_MAX_UPDATE_BYTES", "")
	t.Setenv("AU_OUTLINE_MAX_SNAPSHOT_BYTES", "")
	t.Setenv("AU_OUTLINE_TOMBSTONE_DAYS", "")
	t.Setenv("AU_OUTLINE_TLS_CERT", "")
	t.Setenv("AU_OUTLINE_TLS_KEY", "")
	t.Setenv("AU_OUTLINE_TEST_MODE", "")
	cfg, err := FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.SignupEnabled || cfg.TrustProxy || cfg.TestMode {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}
	if cfg.DataDir != "./data" || cfg.WebDir != "./dist-web" || cfg.Listen != "127.0.0.1:8787" {
		t.Fatalf("unexpected path defaults: %+v", cfg)
	}
	if cfg.QuotaBytes != DefaultQuotaBytes || cfg.MaxUpdateBytes != DefaultMaxUpdateBytes || cfg.MaxSnapshotBytes != DefaultMaxSnapshotBytes {
		t.Fatalf("unexpected size defaults: %+v", cfg)
	}
	if cfg.TombstoneRetention() != 30*24*time.Hour {
		t.Fatalf("unexpected retention: %v", cfg.TombstoneRetention())
	}

	t.Setenv("AU_OUTLINE_PUBLIC_URL", " https://sync.example.com/// ")
	t.Setenv("AU_OUTLINE_SIGNUP", "closed")
	t.Setenv("AU_OUTLINE_TRUST_PROXY", "1")
	t.Setenv("AU_OUTLINE_TOMBSTONE_DAYS", "7")
	t.Setenv("AU_OUTLINE_TEST_MODE", "1")
	cfg, err = FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.PublicURL != "https://sync.example.com" || cfg.PublicOrigin() != "https://sync.example.com" {
		t.Fatalf("public url not normalized: %q", cfg.PublicURL)
	}
	if cfg.SignupEnabled {
		t.Fatal("closed signup should disable")
	}
	if !cfg.TrustProxy || !cfg.TestMode || cfg.TombstoneRetention() != 7*24*time.Hour {
		t.Fatalf("overrides not applied: %+v", cfg)
	}

	t.Setenv("AU_OUTLINE_PUBLIC_URL", "not-a-url")
	if _, err := FromEnv(); err == nil {
		t.Fatal("invalid public URL should error")
	}
	t.Setenv("AU_OUTLINE_PUBLIC_URL", "")
	t.Setenv("AU_OUTLINE_TLS_CERT", "cert.pem")
	if _, err := FromEnv(); err == nil {
		t.Fatal("TLS cert without key should error")
	}
}
