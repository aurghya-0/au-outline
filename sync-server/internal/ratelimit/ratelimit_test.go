package ratelimit

import (
	"testing"
	"time"
)

func TestAllowAndReset(t *testing.T) {
	l := New()
	now := time.Unix(1000, 0)
	l.now = func() time.Time { return now }
	window := 5 * time.Minute
	for i := range 3 {
		if ok, _ := l.Allow("k", 3, window); !ok {
			t.Fatalf("attempt %d should be allowed", i+1)
		}
	}
	ok, retry := l.Allow("k", 3, window)
	if ok {
		t.Fatal("4th attempt must be limited")
	}
	if retry <= 0 || retry > window {
		t.Fatalf("unexpected retry: %v", retry)
	}
	if ok, _ := l.Allow("other", 3, window); !ok {
		t.Fatal("unrelated key must not be limited")
	}
	l.ResetKey("k")
	if ok, _ := l.Allow("k", 3, window); !ok {
		t.Fatal("reset key should allow again")
	}
	l.Reset()
	if ok, _ := l.Allow("other", 1, window); !ok {
		t.Fatal("reset should clear all keys")
	}
}

func TestWindowExpiryAndCheckHit(t *testing.T) {
	l := New()
	now := time.Unix(1000, 0)
	l.now = func() time.Time { return now }
	window := time.Minute
	if ok, _ := l.Check("login", 2, window); !ok {
		t.Fatal("empty bucket should pass check")
	}
	l.Hit("login", window)
	l.Hit("login", window)
	if ok, retry := l.Check("login", 2, window); ok || retry <= 0 {
		t.Fatal("check should deny after limit hits")
	}
	now = now.Add(window)
	if ok, _ := l.Check("login", 2, window); !ok {
		t.Fatal("expired window should pass check")
	}
	if ok, _ := l.Allow("login", 1, window); !ok {
		t.Fatal("expired window should allow again")
	}
}

func TestSweepRemovesExpired(t *testing.T) {
	l := New()
	now := time.Unix(1000, 0)
	l.now = func() time.Time { return now }
	l.Allow("a", 1, time.Minute)
	l.Allow("b", 1, time.Hour)
	now = now.Add(2 * time.Minute)
	l.Allow("c", 1, time.Minute)
	if _, ok := l.entries["a"]; ok {
		t.Fatal("expired entry should be swept")
	}
	if _, ok := l.entries["b"]; !ok {
		t.Fatal("unexpired entry should remain")
	}
}
