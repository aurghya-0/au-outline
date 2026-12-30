package server

import (
	"bytes"
	"net/http"
	"os"
	"sync"
	"testing"

	"au-outline-sync/internal/config"
	"au-outline-sync/internal/store"
)

func TestIntegrationPeopleDocumentSyncAndIsolation(t *testing.T) {
	app, ts := setupIntegration(t, nil)
	base := ts.URL
	resetState(t, base)
	aliceCookie := signupUser(t, base, "alice", "alice-password-1")
	bobCookie := signupUser(t, base, "bob", "bob-password-1")
	alice := map[string]string{"Cookie": aliceCookie}
	bob := map[string]string{"Cookie": bobCookie}

	if res := doReq(t, http.MethodPost, base+"/api/people/ensure", nil, nil); res.Status != http.StatusUnauthorized {
		t.Fatalf("anonymous ensure: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodGet, base+"/api/people/changes", nil, nil); res.Status != http.StatusUnauthorized {
		t.Fatalf("anonymous changes: %d %s", res.Status, res.Body)
	}

	// Two fresh devices ensure the same account singleton atomically.
	var wg sync.WaitGroup
	statuses := make([]int, 4)
	for i := range statuses {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			statuses[i] = doReq(t, http.MethodPost, base+"/api/people/ensure", nil, alice).Status
		}(i)
	}
	wg.Wait()
	for i, status := range statuses {
		if status != http.StatusOK {
			t.Fatalf("ensure %d: %d", i, status)
		}
	}
	var count int
	if err := app.Store.Pool.QueryRow(t.Context(), `SELECT COUNT(*) FROM people_documents`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("people_documents rows = %d, want 1 singleton", count)
	}
	res := doReq(t, http.MethodPost, base+"/api/people/ensure", nil, alice)
	doc := decodeMap(t, res)["people"].(map[string]any)
	if strField(t, doc, "id") != "people" || numField(t, doc, "cursor") != 0 {
		t.Fatalf("ensure response: %v", doc)
	}

	// Two devices upload independently; server orders them and enforces idempotency.
	updateA := []byte("alice-device-a-update")
	updateB := []byte("alice-device-b-update")
	resA := doReq(t, http.MethodPut, base+"/api/people/updates/dev-a/1", updateA, alice)
	if resA.Status != http.StatusOK || numField(t, decodeMap(t, resA), "cursor") != 1 {
		t.Fatalf("put A: %d %s", resA.Status, resA.Body)
	}
	resB := doReq(t, http.MethodPut, base+"/api/people/updates/dev-b/1", updateB, alice)
	if resB.Status != http.StatusOK || numField(t, decodeMap(t, resB), "cursor") != 2 {
		t.Fatalf("put B: %d %s", resB.Status, resB.Body)
	}
	resAgain := doReq(t, http.MethodPut, base+"/api/people/updates/dev-a/1", updateA, alice)
	if resAgain.Status != http.StatusOK || numField(t, decodeMap(t, resAgain), "cursor") != 1 {
		t.Fatalf("idempotent put: %d %s", resAgain.Status, resAgain.Body)
	}
	if res := doReq(t, http.MethodPut, base+"/api/people/updates/dev-a/1", []byte("different"), alice); res.Status != http.StatusConflict {
		t.Fatalf("seq conflict: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodPut, base+"/api/people/updates/bad%20id/1", updateA, alice); res.Status != http.StatusBadRequest {
		t.Fatalf("bad device: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodPut, base+"/api/people/updates/dev-a/0", updateA, alice); res.Status != http.StatusBadRequest {
		t.Fatalf("bad seq: %d %s", res.Status, res.Body)
	}

	res = doReq(t, http.MethodGet, base+"/api/people/changes?since=0&limit=10", nil, alice)
	page := decodeMap(t, res)
	if numField(t, page, "cursor") != 2 || page["snapshot"] != nil {
		t.Fatalf("changes page: %v", page)
	}
	updates := decodeSlice(t, page, "updates")
	if len(updates) != 2 || numField(t, updates[0].(map[string]any), "cursor") != 1 {
		t.Fatalf("updates: %v", updates)
	}
	expectedUpdates := [][]byte{updateA, updateB}
	for i, cursor := range []string{"1", "2"} {
		res := doReq(t, http.MethodGet, base+"/api/people/updates/"+cursor, nil, alice)
		if res.Status != http.StatusOK || !bytes.Equal(res.Body, expectedUpdates[i]) {
			t.Fatalf("get update %s: %d %q", cursor, res.Status, res.Body)
		}
	}
	res = doReq(t, http.MethodGet, base+"/api/people/updates?from=1&to=2", nil, alice)
	if res.Status != http.StatusOK || !bytes.Equal(res.Body, append(append([]byte{}, updateA...), updateB...)) {
		t.Fatalf("get people update range: %d %q", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodGet, base+"/api/people/updates?from=2&to=1", nil, alice); res.Status != http.StatusBadRequest {
		t.Fatalf("invalid people update range: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/people/updates?from=1&to=9", nil, alice)
	if res.Status != http.StatusConflict {
		t.Fatalf("missing people update range: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodGet, base+"/api/people/changes?since=3", nil, alice); res.Status != http.StatusConflict {
		t.Fatalf("cursor ahead: %d %s", res.Status, res.Body)
	}

	// Snapshot covers cursor 2 and prunes covered updates.
	snapBytes := []byte("people-snapshot")
	res = doReq(t, http.MethodPut, base+"/api/people/snapshot?coversCursor=2", snapBytes, alice)
	if res.Status != http.StatusOK || numField(t, decodeMap(t, res), "cursor") != 2 {
		t.Fatalf("put snapshot: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/people/changes?since=0", nil, alice)
	page = decodeMap(t, res)
	if page["snapshot"] == nil || len(decodeSlice(t, page, "updates")) != 0 {
		t.Fatalf("changes after snapshot: %v", page)
	}
	if res := doReq(t, http.MethodGet, base+"/api/people/updates/1", nil, alice); res.Status != http.StatusNotFound {
		t.Fatalf("covered update still present: %d", res.Status)
	}
	if res := doReq(t, http.MethodGet, base+"/api/people/updates?from=1&to=1", nil, alice); res.Status != http.StatusConflict {
		t.Fatalf("pruned people update range: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodGet, base+"/api/people/snapshot", nil, alice); res.Status != http.StatusOK || string(res.Body) != string(snapBytes) {
		t.Fatalf("get snapshot: %d %q", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodPut, base+"/api/people/snapshot?coversCursor=3", snapBytes, alice); res.Status != http.StatusBadRequest {
		t.Fatalf("snapshot ahead: %d %s", res.Status, res.Body)
	}
	if referenced, err := store.BlobReferencedByAny(t.Context(), app.Store.Pool, shaHex(snapBytes)); err != nil || !referenced {
		t.Fatalf("people snapshot blob not referenced: ref=%v err=%v", referenced, err)
	}

	// People data is account-scoped and never appears as an outline or via sharing.
	res = doReq(t, http.MethodGet, base+"/api/people/changes", nil, bob)
	if page := decodeMap(t, res); numField(t, page, "cursor") != 0 || len(decodeSlice(t, page, "updates")) != 0 {
		t.Fatalf("bob sees alice people: %v", page)
	}
	if res := doReq(t, http.MethodGet, base+"/api/people/snapshot", nil, bob); res.Status != http.StatusNotFound {
		t.Fatalf("bob sees alice snapshot: %d", res.Status)
	}
	if res := doReq(t, http.MethodGet, base+"/api/outlines", nil, alice); len(decodeSlice(t, decodeMap(t, res), "outlines")) != 0 {
		t.Fatalf("people leaked into outline list: %s", res.Body)
	}
	if res := doReq(t, http.MethodGet, base+"/api/outlines/people/updates/1", nil, alice); res.Status == http.StatusOK {
		t.Fatalf("people resource served through outlines endpoint")
	}

	// Wait wakes immediately when another device writes a later update.
	res = doReq(t, http.MethodPut, base+"/api/people/updates/dev-a/2", []byte("third"), alice)
	if res.Status != http.StatusOK {
		t.Fatalf("put third: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/people/wait?since=2&timeout=1000", nil, alice)
	if res.Status != http.StatusOK || !decodeMap(t, res)["changed"].(bool) {
		t.Fatalf("wait: %d %s", res.Status, res.Body)
	}
}

func TestIntegrationPeopleQuotaAndAccountCleanup(t *testing.T) {
	app, ts := setupIntegration(t, func(cfg *config.Config) {
		cfg.QuotaBytes = 10
	})
	base := ts.URL
	resetState(t, base)
	cookie := signupUser(t, base, "alice", "alice-password-1")
	alice := map[string]string{"Cookie": cookie}

	res := doReq(t, http.MethodPut, base+"/api/people/updates/dev-a/1", []byte("123456"), alice)
	if res.Status != http.StatusOK {
		t.Fatalf("put within quota: %d %s", res.Status, res.Body)
	}
	sha := shaHex([]byte("123456"))
	if res := doReq(t, http.MethodPut, base+"/api/people/updates/dev-b/1", []byte("12345"), alice); res.Status != http.StatusRequestEntityTooLarge {
		t.Fatalf("put over quota: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodPut, base+"/api/people/snapshot?coversCursor=0", []byte("1234"), alice)
	if res.Status != http.StatusOK {
		t.Fatalf("snapshot within quota: %d %s", res.Status, res.Body)
	}
	snapSHA := shaHex([]byte("1234"))
	if referenced, err := store.BlobReferencedByAny(t.Context(), app.Store.Pool, snapSHA); err != nil || !referenced {
		t.Fatalf("snapshot should be referenced: %v %v", referenced, err)
	}
	// Delete account through the web API and verify both people blobs are removed.
	res = doJSON(t, http.MethodPost, base+"/api/account/delete", map[string]any{
		"password": "alice-password-1",
	}, alice)
	if res.Status != http.StatusNoContent {
		t.Fatalf("delete account: %d %s", res.Status, res.Body)
	}
	for _, blobSHA := range []string{sha, snapSHA} {
		if _, err := os.Stat(mustBlobPath(t, app, blobSHA)); !os.IsNotExist(err) {
			t.Fatalf("people blob %s survived account delete: %v", blobSHA, err)
		}
	}
}
