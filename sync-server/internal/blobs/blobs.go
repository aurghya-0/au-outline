package blobs

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

var (
	ErrTooLarge = errors.New("blob too large")
	ErrNotFound = errors.New("blob not found")
)

var shaRE = regexp.MustCompile(`^[0-9a-f]{64}$`)

// Store is a content-addressed blob store rooted under <data>/blobs with temp uploads in <data>/tmp.
type Store struct {
	Root    string
	TempDir string
}

// New creates a store under dataDir.
func New(dataDir string) *Store {
	return &Store{
		Root:    filepath.Join(dataDir, "blobs"),
		TempDir: filepath.Join(dataDir, "tmp"),
	}
}

func (s *Store) pathFor(sha string) (string, error) {
	if !shaRE.MatchString(sha) {
		return "", fmt.Errorf("invalid blob hash")
	}
	return filepath.Join(s.Root, sha[:2], sha), nil
}

// PathFor returns the filesystem path for a blob hash.
func (s *Store) PathFor(sha string) (string, error) { return s.pathFor(sha) }

// WriteTemp streams r to a temp file while hashing it, enforcing maxBytes. The caller must
// either CommitTemp the returned path or call RemoveTemp.
func (s *Store) WriteTemp(r io.Reader, maxBytes int64) (sha string, size int64, tmpPath string, err error) {
	if err := os.MkdirAll(s.TempDir, 0o755); err != nil {
		return "", 0, "", err
	}
	f, err := os.CreateTemp(s.TempDir, "upload-*")
	if err != nil {
		return "", 0, "", err
	}
	tmpPath = f.Name()
	cleanup := func() {
		_ = f.Close()
		_ = os.Remove(tmpPath)
	}
	h := sha256.New()
	// LimitReader with max+1 lets us distinguish exact-limit from too-large without buffering.
	var reader io.Reader = r
	if maxBytes >= 0 {
		reader = io.LimitReader(r, maxBytes+1)
	}
	n, copyErr := io.Copy(io.MultiWriter(f, h), reader)
	if copyErr != nil {
		cleanup()
		return "", 0, "", copyErr
	}
	if maxBytes >= 0 && n > maxBytes {
		cleanup()
		return "", 0, "", ErrTooLarge
	}
	if err := f.Sync(); err != nil {
		cleanup()
		return "", 0, "", err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return "", 0, "", err
	}
	return hex.EncodeToString(h.Sum(nil)), n, tmpPath, nil
}

// CommitTemp atomically moves a synced temp file to its content-addressed final path.
// A concurrent writer of identical bytes is treated as success.
func (s *Store) CommitTemp(tmpPath, sha string) error {
	target, err := s.pathFor(sha)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, target); err != nil {
		// Windows cannot rename over an existing file, and another request may have won.
		if _, statErr := os.Stat(target); statErr == nil {
			_ = os.Remove(tmpPath)
			return nil
		}
		return err
	}
	return nil
}

// RemoveTemp removes a temp upload, ignoring missing files.
func (s *Store) RemoveTemp(tmpPath string) {
	if tmpPath == "" {
		return
	}
	_ = os.Remove(tmpPath)
}

// PutBytes stores bytes directly (used by tests and small callers).
func (s *Store) PutBytes(b []byte) (sha string, size int64, err error) {
	sha, size, tmp, err := s.WriteTemp(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		return "", 0, err
	}
	if err := s.CommitTemp(tmp, sha); err != nil {
		s.RemoveTemp(tmp)
		return "", 0, err
	}
	return sha, size, nil
}

// Open opens a blob for reading.
func (s *Store) Open(sha string) (*os.File, error) {
	target, err := s.pathFor(sha)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(target)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return f, nil
}

// Read returns the full blob bytes.
func (s *Store) Read(sha string) ([]byte, error) {
	f, err := s.Open(sha)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(f)
}

// Remove deletes a blob, ignoring missing files.
func (s *Store) Remove(sha string) error {
	target, err := s.pathFor(sha)
	if err != nil {
		return err
	}
	if err := os.Remove(target); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

// Clear deletes all blobs and temp uploads and recreates the directories.
func (s *Store) Clear() error {
	for _, dir := range []string{s.Root, s.TempDir} {
		if err := os.RemoveAll(dir); err != nil {
			return err
		}
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	return nil
}

// RemoveUnreferencedOlderThan sweeps blobs modified before cutoff and unreferenced by referenced,
// plus old temp uploads. It returns the number of removed content blobs.
func (s *Store) RemoveUnreferencedOlderThan(cutoff time.Time, referenced func(sha string) (bool, error)) (int, error) {
	removed := 0
	entries, err := os.ReadDir(s.Root)
	if err != nil && !os.IsNotExist(err) {
		return 0, err
	}
	for _, shard := range entries {
		if !shard.IsDir() {
			continue
		}
		files, err := os.ReadDir(filepath.Join(s.Root, shard.Name()))
		if err != nil {
			return removed, err
		}
		for _, file := range files {
			name := file.Name()
			if !shaRE.MatchString(name) {
				continue
			}
			full := filepath.Join(s.Root, shard.Name(), name)
			info, err := file.Info()
			if err != nil {
				if os.IsNotExist(err) {
					continue
				}
				return removed, err
			}
			if !info.ModTime().Before(cutoff) {
				continue
			}
			ref, err := referenced(name)
			if err != nil {
				return removed, err
			}
			if ref {
				continue
			}
			if err := os.Remove(full); err != nil && !os.IsNotExist(err) {
				return removed, err
			}
			removed++
		}
	}
	// Clean stale temp uploads left by crashed requests.
	if temps, err := os.ReadDir(s.TempDir); err == nil {
		for _, f := range temps {
			if f.IsDir() {
				continue
			}
			info, err := f.Info()
			if err != nil || !info.ModTime().Before(cutoff) {
				continue
			}
			_ = os.Remove(filepath.Join(s.TempDir, f.Name()))
		}
	}
	return removed, nil
}
