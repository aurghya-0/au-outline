package ratelimit

import (
	"sync"
	"time"
)

const maxEntries = 100000

type entry struct {
	count   int
	resetAt time.Time
}

// Limiter is an in-memory fixed-window counter keyed by arbitrary strings (client IP, IP+username).
type Limiter struct {
	mu        sync.Mutex
	entries   map[string]*entry
	now       func() time.Time
	lastSweep time.Time
}

func New() *Limiter {
	return &Limiter{entries: make(map[string]*entry), now: time.Now}
}

// Allow increments the counter when under limit and reports whether the request is allowed.
// If denied, retryAfter is the time until the current window resets.
func (l *Limiter) Allow(key string, limit int, window time.Duration) (allowed bool, retryAfter time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	l.sweepLocked(now)
	e := l.entries[key]
	if e == nil || !now.Before(e.resetAt) {
		e = &entry{count: 0, resetAt: now.Add(window)}
		l.entries[key] = e
	}
	if e.count >= limit {
		return false, e.resetAt.Sub(now)
	}
	e.count++
	return true, 0
}

// Check reports whether the key is currently under limit without consuming an attempt.
func (l *Limiter) Check(key string, limit int, window time.Duration) (allowed bool, retryAfter time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	e := l.entries[key]
	if e == nil || !now.Before(e.resetAt) {
		return true, 0
	}
	if e.count >= limit {
		return false, e.resetAt.Sub(now)
	}
	return true, 0
}

// Hit records a failed attempt without checking the limit.
func (l *Limiter) Hit(key string, window time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	l.sweepLocked(now)
	e := l.entries[key]
	if e == nil || !now.Before(e.resetAt) {
		l.entries[key] = &entry{count: 1, resetAt: now.Add(window)}
		return
	}
	e.count++
}

// ResetKey removes a single key (e.g. after a successful login).
func (l *Limiter) ResetKey(key string) {
	l.mu.Lock()
	delete(l.entries, key)
	l.mu.Unlock()
}

// Reset clears all buckets (used by test-mode /__reset).
func (l *Limiter) Reset() {
	l.mu.Lock()
	l.entries = make(map[string]*entry)
	l.lastSweep = time.Time{}
	l.mu.Unlock()
}

func (l *Limiter) sweepLocked(now time.Time) {
	if len(l.entries) == 0 {
		return
	}
	if now.Sub(l.lastSweep) < time.Minute && len(l.entries) < maxEntries {
		return
	}
	l.lastSweep = now
	for key, e := range l.entries {
		if !now.Before(e.resetAt) {
			delete(l.entries, key)
		}
	}
	// Bound memory even if a flood of unexpired keys arrives.
	for len(l.entries) >= maxEntries {
		for key := range l.entries {
			delete(l.entries, key)
			break
		}
	}
}
