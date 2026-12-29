package server

import "sync"

// waitBroker wakes long-poll /wait handlers immediately after commits in this
// process. Other server processes still converge via the fallback DB poll.
type waitBroker struct {
	mu      sync.Mutex
	waiters map[string]map[chan struct{}]struct{}
}

func newWaitBroker() *waitBroker {
	return &waitBroker{waiters: make(map[string]map[chan struct{}]struct{})}
}

func waitKey(outlineID string) string {
	return outlineID
}

func (b *waitBroker) subscribe(outlineID string) (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	key := waitKey(outlineID)
	b.mu.Lock()
	set := b.waiters[key]
	if set == nil {
		set = make(map[chan struct{}]struct{})
		b.waiters[key] = set
	}
	set[ch] = struct{}{}
	b.mu.Unlock()
	unsubscribe := func() {
		b.mu.Lock()
		if set := b.waiters[key]; set != nil {
			delete(set, ch)
			if len(set) == 0 {
				delete(b.waiters, key)
			}
		}
		b.mu.Unlock()
	}
	return ch, unsubscribe
}

func (b *waitBroker) notify(outlineID string) {
	key := waitKey(outlineID)
	b.mu.Lock()
	for ch := range b.waiters[key] {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
	b.mu.Unlock()
}
