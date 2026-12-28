package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"

	"golang.org/x/crypto/argon2"
	"golang.org/x/crypto/scrypt"
)

const (
	MinPasswordLength = 10
	MaxPasswordLength = 512

	argonTime    = 2
	argonMemory  = 64 * 1024
	argonThreads = 4
	argonKeyLen  = 32
	argonSaltLen = 16
)

var (
	ErrPasswordTooShort = errors.New("password must be at least 10 characters")
	ErrPasswordTooLong  = errors.New("password must be at most 512 characters")
)

// ValidatePassword enforces the password length bounds.
func ValidatePassword(password string) error {
	if len(password) < MinPasswordLength {
		return ErrPasswordTooShort
	}
	if len(password) > MaxPasswordLength {
		return ErrPasswordTooLong
	}
	return nil
}

// HashPassword produces an Argon2id encoded hash with a fresh random 16-byte salt.
func HashPassword(password string) (string, error) {
	if err := ValidatePassword(password); err != nil {
		return "", err
	}
	salt := make([]byte, argonSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	return encodeArgon2id(password, salt), nil
}

func encodeArgon2id(password string, salt []byte) string {
	derived := argon2.IDKey([]byte(password), salt, argonTime, argonMemory, argonThreads, argonKeyLen)
	return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s",
		argonMemory, argonTime, argonThreads,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(derived),
	)
}

// VerifyPassword verifies an Argon2id hash or a legacy scrypt hash produced by the old
// TypeScript server (scrypt$N$r$p$<b64url salt>$<b64url hash>).
func VerifyPassword(password, stored string) bool {
	if strings.HasPrefix(stored, "$argon2id$") {
		return verifyArgon2id(password, stored)
	}
	if strings.HasPrefix(stored, "scrypt$") {
		return verifyLegacyScrypt(password, stored)
	}
	return false
}

// IsLegacyHash reports whether the stored hash should be transparently upgraded after login.
func IsLegacyHash(stored string) bool {
	return strings.HasPrefix(stored, "scrypt$")
}

func verifyArgon2id(password, stored string) bool {
	parts := strings.Split(stored, "$")
	// ["", "argon2id", "v=19", "m=..,t=..,p=..", salt, hash]
	if len(parts) != 6 || parts[0] != "" || parts[1] != "argon2id" || parts[2] != "v=19" {
		return false
	}
	var memory uint32 = argonMemory
	var time uint32 = argonTime
	var threads uint8 = argonThreads
	for _, kv := range strings.Split(parts[3], ",") {
		pair := strings.SplitN(kv, "=", 2)
		if len(pair) != 2 {
			return false
		}
		n, err := strconv.ParseUint(pair[1], 10, 32)
		if err != nil || n == 0 {
			return false
		}
		switch pair[0] {
		case "m":
			if n > 256*1024 {
				return false
			}
			memory = uint32(n)
		case "t":
			if n > 10 {
				return false
			}
			time = uint32(n)
		case "p":
			if n > 16 {
				return false
			}
			threads = uint8(n)
		default:
			return false
		}
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) == 0 {
		return false
	}
	expected, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(expected) == 0 {
		return false
	}
	derived := argon2.IDKey([]byte(password), salt, time, memory, threads, uint32(len(expected)))
	return subtle.ConstantTimeCompare(derived, expected) == 1
}

func verifyLegacyScrypt(password, stored string) bool {
	parts := strings.Split(stored, "$")
	// ["scrypt", N, r, p, salt, hash]
	if len(parts) != 6 || parts[0] != "scrypt" {
		return false
	}
	n64, err1 := strconv.ParseInt(parts[1], 10, 64)
	r64, err2 := strconv.ParseInt(parts[2], 10, 64)
	p64, err3 := strconv.ParseInt(parts[3], 10, 64)
	if err1 != nil || err2 != nil || err3 != nil || n64 < 2 || n64 > 1<<20 || r64 < 1 || r64 > 64 || p64 < 1 || p64 > 16 {
		return false
	}
	salt, err := decodeURLBase64(parts[4])
	if err != nil || len(salt) == 0 {
		return false
	}
	expected, err := decodeURLBase64(parts[5])
	if err != nil || len(expected) == 0 || len(expected) > 64 {
		return false
	}
	derived, err := scrypt.Key([]byte(password), salt, int(n64), int(r64), int(p64), len(expected))
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(derived, expected) == 1
}

func decodeURLBase64(s string) ([]byte, error) {
	if b, err := base64.RawURLEncoding.DecodeString(s); err == nil {
		return b, nil
	}
	return base64.URLEncoding.DecodeString(s)
}

var (
	dummyOnce sync.Once
	dummyHash string
)

// DummyVerify runs a verification against a fixed hash so unknown/disabled users
// take roughly the same time as a real password check.
func DummyVerify(password string) {
	dummyOnce.Do(func() {
		salt := make([]byte, argonSaltLen)
		for i := range salt {
			salt[i] = byte(i + 1)
		}
		dummyHash = encodeArgon2id("dummy-password-for-timing", salt)
	})
	VerifyPassword(password, dummyHash)
}
