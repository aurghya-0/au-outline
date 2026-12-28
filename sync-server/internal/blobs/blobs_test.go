package blobs

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWriteTempCommitRead(t *testing.T) {
	dir := t.TempDir()
	s := New(dir)
	data := []byte("hello blob")
	sha, size, tmp, err := s.WriteTemp(bytes.NewReader(data), 1024)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(data)
	want := hex.EncodeToString(sum[:])
	if sha != want || size != int64(len(data)) {
		t.Fatalf("sha=%s size=%d", sha, size)
	}
	if _, err := os.Stat(tmp); err != nil {
		t.Fatalf("temp file missing: %v", err)
	}
	if err := s.CommitTemp(tmp, sha); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(tmp); !os.IsNotExist(err) {
		t.Fatalf("temp file should be moved, stat err=%v", err)
	}
	final := filepath.Join(dir, "blobs", sha[:2], sha)
	if _, err := os.Stat(final); err != nil {
		t.Fatalf("final blob missing: %v", err)
	}
	got, err := s.Read(sha)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, data) {
		t.Fatalf("bytes mismatch: %q", got)
	}
	if _, err := s.PathFor("../evil"); err == nil {
		t.Fatal("invalid hash must be rejected")
	}
	if err := s.Remove(sha); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Read(sha); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected not found, got %v", err)
	}
	if err := s.Remove(sha); err != nil {
		t.Fatalf("removing missing blob should be ok: %v", err)
	}
}

func TestWriteTempTooLargeCleansTemp(t *testing.T) {
	dir := t.TempDir()
	s := New(dir)
	_, _, _, err := s.WriteTemp(bytes.NewReader([]byte("12345")), 4)
	if !errors.Is(err, ErrTooLarge) {
		t.Fatalf("expected ErrTooLarge, got %v", err)
	}
	entries, err := os.ReadDir(s.TempDir)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("temp files left behind: %d", len(entries))
	}
	// Exact limit is fine.
	if _, size, tmp, err := s.WriteTemp(bytes.NewReader([]byte("1234")), 4); err != nil || size != 4 {
		t.Fatalf("exact limit failed: size=%d err=%v", size, err)
	} else {
		s.RemoveTemp(tmp)
	}
}

func TestPutBytesDedupAndClear(t *testing.T) {
	dir := t.TempDir()
	s := New(dir)
	sha1, size1, err := s.PutBytes([]byte("same"))
	if err != nil {
		t.Fatal(err)
	}
	sha2, size2, err := s.PutBytes([]byte("same"))
	if err != nil {
		t.Fatal(err)
	}
	if sha1 != sha2 || size1 != size2 || size1 != 4 {
		t.Fatalf("dedup mismatch: %s %d / %s %d", sha1, size1, sha2, size2)
	}
	// Existing target: commit overwrites onto existing path (Windows rename semantics handled).
	sha, _, tmp, err := s.WriteTemp(bytes.NewReader([]byte("same")), 100)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.CommitTemp(tmp, sha); err != nil {
		t.Fatalf("commit over existing blob: %v", err)
	}
	if err := s.Clear(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Read(sha1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("clear should remove blobs: %v", err)
	}
}

func TestRemoveUnreferencedOlderThan(t *testing.T) {
	dir := t.TempDir()
	s := New(dir)
	oldRef, _, err := s.PutBytes([]byte("old-ref"))
	if err != nil {
		t.Fatal(err)
	}
	oldOrphan, _, err := s.PutBytes([]byte("old-orphan"))
	if err != nil {
		t.Fatal(err)
	}
	fresh, _, err := s.PutBytes([]byte("fresh"))
	if err != nil {
		t.Fatal(err)
	}
	oldTime := time.Now().Add(-2 * time.Hour)
	if err := os.Chtimes(filepath.Join(s.Root, oldRef[:2], oldRef), oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(filepath.Join(s.Root, oldOrphan[:2], oldOrphan), oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	// Add an old temp file.
	if err := os.MkdirAll(s.TempDir, 0o755); err != nil {
		t.Fatal(err)
	}
	tmpOld := filepath.Join(s.TempDir, "upload-old")
	if err := os.WriteFile(tmpOld, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(tmpOld, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	removed, err := s.RemoveUnreferencedOlderThan(time.Now().Add(-time.Hour), func(sha string) (bool, error) {
		return sha == oldRef, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if removed != 1 {
		t.Fatalf("expected 1 removed blob, got %d", removed)
	}
	if _, err := s.Read(oldRef); err != nil {
		t.Fatal("referenced old blob must remain")
	}
	if _, err := s.Read(oldOrphan); !errors.Is(err, ErrNotFound) {
		t.Fatal("unreferenced old blob should be removed")
	}
	if _, err := s.Read(fresh); err != nil {
		t.Fatal("fresh blob must remain")
	}
	if _, err := os.Stat(tmpOld); !os.IsNotExist(err) {
		t.Fatal("old temp upload should be removed")
	}
}
