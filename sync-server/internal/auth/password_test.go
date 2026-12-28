package auth

import (
	"crypto/rand"
	"encoding/base64"
	"strings"
	"testing"

	"golang.org/x/crypto/scrypt"
)

func TestArgon2idHashAndVerify(t *testing.T) {
	pw := "correct-horse-battery"
	if err := ValidatePassword(pw); err != nil {
		t.Fatal(err)
	}
	hash, err := HashPassword(pw)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(hash, "$argon2id$v=19$m=65536,t=2,p=4$") {
		t.Fatalf("unexpected hash format: %s", hash)
	}
	parts := strings.Split(hash, "$")
	if len(parts) != 6 {
		t.Fatalf("expected 6 parts, got %d", len(parts))
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) != 16 {
		t.Fatalf("salt len=%d err=%v", len(salt), err)
	}
	derived, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(derived) != 32 {
		t.Fatalf("hash len=%d err=%v", len(derived), err)
	}
	if !VerifyPassword(pw, hash) {
		t.Fatal("correct password should verify")
	}
	if VerifyPassword("wrong-password", hash) {
		t.Fatal("wrong password must not verify")
	}
	if IsLegacyHash(hash) {
		t.Fatal("argon hash must not be legacy")
	}
	// Fresh salt each time.
	hash2, err := HashPassword(pw)
	if err != nil {
		t.Fatal(err)
	}
	if hash == hash2 {
		t.Fatal("hashes should use random salts")
	}
}

func TestMalformedHashesFail(t *testing.T) {
	cases := []string{
		"",
		"plain-text",
		"$argon2id$v=19$m=65536,t=2,p=4$notbase64!$abc",
		"$argon2id$v=19$m=99999999,t=2,p=4$c2FsdA$aGFzaA",
		"$argon2id$v=19$m=65536,t=99,p=4$c2FsdA$aGFzaA",
		"$argon2id$v=18$m=65536,t=2,p=4$c2FsdA$aGFzaA",
		"scrypt$0$8$1$c2FsdA$aGFzaA",
		"scrypt$16384$8$1$!!!$aGFzaA",
		"scrypt$16384$8",
	}
	for _, hash := range cases {
		if VerifyPassword("anything", hash) {
			t.Errorf("malformed hash verified: %q", hash)
		}
	}
}

func TestLegacyScryptVerification(t *testing.T) {
	pw := "legacy-password"
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		t.Fatal(err)
	}
	derived, err := scrypt.Key([]byte(pw), salt, 16384, 8, 1, 32)
	if err != nil {
		t.Fatal(err)
	}
	legacy := "scrypt$16384$8$1$" + base64.RawURLEncoding.EncodeToString(salt) + "$" + base64.RawURLEncoding.EncodeToString(derived)
	if !IsLegacyHash(legacy) {
		t.Fatal("expected legacy prefix detection")
	}
	if !VerifyPassword(pw, legacy) {
		t.Fatal("legacy correct password should verify")
	}
	if VerifyPassword("wrong-password", legacy) {
		t.Fatal("legacy wrong password must not verify")
	}
	// Padded URL encoding is also accepted.
	padded := "scrypt$16384$8$1$" + base64.URLEncoding.EncodeToString(salt) + "$" + base64.URLEncoding.EncodeToString(derived)
	if !VerifyPassword(pw, padded) {
		t.Fatal("padded legacy encoding should verify")
	}
}

func TestValidatePasswordBounds(t *testing.T) {
	if err := ValidatePassword("123456789"); err == nil {
		t.Fatal("9-char password must be rejected")
	}
	if err := ValidatePassword("1234567890"); err != nil {
		t.Fatalf("10-char password rejected: %v", err)
	}
	if err := ValidatePassword(strings.Repeat("a", 512)); err != nil {
		t.Fatalf("512-char password rejected: %v", err)
	}
	if err := ValidatePassword(strings.Repeat("a", 513)); err == nil {
		t.Fatal("513-char password must be rejected")
	}
}

func TestDummyVerify(t *testing.T) {
	DummyVerify("anything")
	DummyVerify("something-else")
}

func TestUsernamesTokensCookies(t *testing.T) {
	u, err := ValidateUsername("  Alice_1.name-ok ")
	if err != nil || u != "alice_1.name-ok" {
		t.Fatalf("normalize/validate failed: %q %v", u, err)
	}
	for _, bad := range []string{"", "a b", "bad/slash", "ümlaut", strings.Repeat("a", 65)} {
		if _, err := ValidateUsername(bad); err == nil {
			t.Errorf("expected invalid username: %q", bad)
		}
	}
	token, err := NewDeviceToken()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(token, "auo_") || len(token) < 40 {
		t.Fatalf("unexpected device token: %q", token)
	}
	hashed := HashToken(token)
	if len(hashed) != 64 {
		t.Fatalf("hash token length: %d", len(hashed))
	}
	for _, r := range hashed {
		if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f')) {
			t.Fatalf("hash token not hex: %q", hashed)
		}
	}
	cookie := AuthCookie("abc", true)
	for _, want := range []string{"au_session=abc", "HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=2592000", "Secure"} {
		if !strings.Contains(cookie, want) {
			t.Errorf("auth cookie missing %q: %s", want, cookie)
		}
	}
	if strings.Contains(AuthCookie("abc", false), "Secure") {
		t.Error("insecure cookie must not have Secure")
	}
	if !strings.Contains(ClearAuthCookie(false), "Max-Age=0") {
		t.Error("clear cookie must expire")
	}
	if got := ParseCookie("foo=bar; au_session=tok%2Ben; x=y", "au_session"); got != "tok+en" {
		t.Fatalf("parse cookie: %q", got)
	}
	if got := ParseCookie("foo=bar", "au_session"); got != "" {
		t.Fatalf("missing cookie: %q", got)
	}
}
