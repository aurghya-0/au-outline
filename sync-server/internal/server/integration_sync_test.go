package server

import (
	"context"
	"encoding/base64"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"au-outline-sync/internal/config"
	"au-outline-sync/internal/store"
)

func putUpdate(t *testing.T, base, outline, device string, seq int, body []byte, headers map[string]string) httpResult {
	t.Helper()
	url := base + "/api/outlines/" + outline + "/updates/" + device + "/" + itoa(seq)
	return doReq(t, http.MethodPut, url, body, headers)
}

func putSnapshot(t *testing.T, base, outline, query string, body []byte, headers map[string]string) httpResult {
	t.Helper()
	url := base + "/api/outlines/" + outline + "/snapshot"
	if query != "" {
		url += "?" + query
	}
	return doReq(t, http.MethodPut, url, body, headers)
}

func itoa(v int) string {
	return strconv.Itoa(v)
}

func TestIntegrationDevicesLifecycle(t *testing.T) {
	app, ts := setupIntegration(t, nil)
	base := ts.URL
	ctx := context.Background()
	resetState(t, base)
	cookie := mustLogin(t, base, "tester", "test-password", nil)
	authed := map[string]string{"Cookie": cookie}

	res := doReq(t, http.MethodGet, base+"/api/devices", nil, authed)
	if res.Status != 200 || !strings.Contains(string(res.Body), `"devices":[]`) {
		t.Fatalf("empty devices: %d %s", res.Status, res.Body)
	}

	res = doJSON(t, http.MethodPost, base+"/api/devices", map[string]any{"name": "  Laptop  "}, authed)
	if res.Status != http.StatusCreated {
		t.Fatalf("create device: %d %s", res.Status, res.Body)
	}
	if res.Header.Get("Set-Cookie") != "" {
		t.Fatal("device creation must not set cookie")
	}
	body := decodeMap(t, res)
	device := body["device"].(map[string]any)
	deviceID := strField(t, device, "id")
	token := strField(t, body, "token")
	if strField(t, device, "name") != "Laptop" || device["lastSeenAt"] != nil || device["revokedAt"] != nil {
		t.Fatalf("unexpected device: %v", device)
	}
	if !strings.HasPrefix(token, "auo_") {
		t.Fatalf("token prefix: %q", token)
	}
	var storedHash string
	if err := app.Store.Pool.QueryRow(ctx, "SELECT token_hash FROM devices WHERE id = $1", deviceID).Scan(&storedHash); err != nil {
		t.Fatal(err)
	}
	if storedHash == token || len(storedHash) != 64 {
		t.Fatalf("device token must be stored hashed: %q", storedHash)
	}

	// Device token authenticates /me and updates lastSeenAt.
	bearer := map[string]string{"Authorization": "Bearer " + token}
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, bearer)
	if res.Status != 200 {
		t.Fatalf("device me: %d %s", res.Status, res.Body)
	}
	if decodeMap(t, res)["deviceId"] != deviceID {
		t.Fatalf("deviceId mismatch: %s", res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/devices", nil, authed)
	devices := decodeSlice(t, decodeMap(t, res), "devices")
	if len(devices) != 1 || devices[0].(map[string]any)["lastSeenAt"] == nil {
		t.Fatalf("expected lastSeenAt after device auth: %v", devices)
	}

	// Origin rejection for device mutations.
	res = doJSON(t, http.MethodPost, base+"/api/devices", map[string]any{"name": "X"}, map[string]string{
		"Cookie": cookie, "Origin": "http://evil.example",
	})
	if res.Status != http.StatusForbidden {
		t.Fatalf("evil origin device create: %d", res.Status)
	}
	// Default name.
	res = doJSON(t, http.MethodPost, base+"/api/devices", map[string]any{}, authed)
	if res.Status != http.StatusCreated || decodeMap(t, res)["device"].(map[string]any)["name"] != "Device" {
		t.Fatalf("default device name: %d %s", res.Status, res.Body)
	}

	// Invalid/missing deletes.
	res = doReq(t, http.MethodDelete, base+"/api/devices/bad%20id", nil, authed)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("invalid device id: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodDelete, base+"/api/devices/dev_missing", nil, authed)
	if res.Status != http.StatusNotFound {
		t.Fatalf("missing device: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodDelete, base+"/api/devices/"+deviceID, nil, authed)
	if res.Status != 200 || decodeMap(t, res)["revoked"] != true {
		t.Fatalf("revoke device: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodDelete, base+"/api/devices/"+deviceID, nil, authed)
	if res.Status != http.StatusNotFound {
		t.Fatalf("double revoke: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, bearer)
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("revoked token should fail: %d", res.Status)
	}
	res = doReq(t, http.MethodGet, base+"/api/devices", nil, authed)
	devices = decodeSlice(t, decodeMap(t, res), "devices")
	revokedSeen := false
	for _, d := range devices {
		if d.(map[string]any)["revokedAt"] != nil {
			revokedSeen = true
		}
	}
	if len(devices) != 2 || !revokedSeen {
		t.Fatalf("expected revoked device listed: %v", devices)
	}
}

func TestIntegrationOutlineSyncFlow(t *testing.T) {
	app, ts := setupIntegration(t, nil)
	base := ts.URL
	resetState(t, base)
	cookie := mustLogin(t, base, "tester", "test-password", nil)
	authed := map[string]string{"Cookie": cookie}

	hello := []byte("hello")
	world := []byte("world")
	helloSHA := shaHex(hello)
	worldSHA := shaHex(world)

	// Origin rejection before any outline exists.
	res := putUpdate(t, base, "outline1", "dev_a", 1, hello, map[string]string{
		"Cookie": cookie, "Origin": "http://evil.example",
	})
	if res.Status != http.StatusForbidden {
		t.Fatalf("evil origin update: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines", nil, authed)
	if len(decodeSlice(t, decodeMap(t, res), "outlines")) != 0 {
		t.Fatalf("rejected request created outline: %s", res.Body)
	}

	// seq 1 with allowed Origin.
	res = putUpdate(t, base, "outline1", "dev_a", 1, hello, map[string]string{
		"Cookie": cookie, "Origin": testOrigin,
	})
	if res.Status != 200 {
		t.Fatalf("put update 1: %d %s", res.Status, res.Body)
	}
	meta := decodeMap(t, res)
	if numField(t, meta, "cursor") != 1 || strField(t, meta, "sha256") != helloSHA || numField(t, meta, "size") != 5 {
		t.Fatalf("put update 1 meta: %v", meta)
	}
	if _, err := os.Stat(mustBlobPath(t, app, helloSHA)); err != nil {
		t.Fatalf("blob not stored: %v", err)
	}

	// Idempotent duplicate.
	res = putUpdate(t, base, "outline1", "dev_a", 1, hello, authed)
	if res.Status != 200 || numField(t, decodeMap(t, res), "cursor") != 1 {
		t.Fatalf("idempotent duplicate: %d %s", res.Status, res.Body)
	}
	// Conflict same seq different bytes, no orphan blob.
	diff := []byte("different")
	res = putUpdate(t, base, "outline1", "dev_a", 1, diff, authed)
	if res.Status != http.StatusConflict || decodeMap(t, res)["error"] != "sequence conflict" {
		t.Fatalf("sequence conflict: %d %s", res.Status, res.Body)
	}
	if _, err := os.Stat(mustBlobPath(t, app, shaHex(diff))); !os.IsNotExist(err) {
		t.Fatalf("conflict left orphan blob: %v", err)
	}
	assertTempEmpty(t, app)

	// More updates.
	res = putUpdate(t, base, "outline1", "dev_a", 2, world, authed)
	if res.Status != 200 || numField(t, decodeMap(t, res), "cursor") != 2 {
		t.Fatalf("update 2: %d %s", res.Status, res.Body)
	}
	res = putUpdate(t, base, "outline1", "dev_a", 3, hello, authed)
	if res.Status != 200 || numField(t, decodeMap(t, res), "cursor") != 3 {
		t.Fatalf("update 3: %d %s", res.Status, res.Body)
	}

	// List outlines.
	res = doReq(t, http.MethodGet, base+"/api/outlines", nil, authed)
	outlines := decodeSlice(t, decodeMap(t, res), "outlines")
	if len(outlines) != 1 {
		t.Fatalf("outline count: %v", outlines)
	}
	o := outlines[0].(map[string]any)
	if strField(t, o, "id") != "outline1" || numField(t, o, "cursor") != 3 || o["deletedAt"] != nil {
		t.Fatalf("outline list entry: %v", o)
	}
	if numField(t, o, "updatedAt") <= 0 {
		t.Fatalf("updatedAt missing: %v", o)
	}

	// changes.
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/changes?since=0&limit=200", nil, authed)
	changes := decodeMap(t, res)
	if numField(t, changes, "cursor") != 3 || changes["snapshot"] != nil || numField(t, changes, "nextCursor") != 3 {
		t.Fatalf("changes: %v", changes)
	}
	updates := decodeSlice(t, changes, "updates")
	if len(updates) != 3 {
		t.Fatalf("changes updates: %v", updates)
	}
	if numField(t, updates[0].(map[string]any), "cursor") != 1 || strField(t, updates[0].(map[string]any), "sha256") != helloSHA ||
		numField(t, updates[1].(map[string]any), "cursor") != 2 || strField(t, updates[1].(map[string]any), "sha256") != worldSHA ||
		numField(t, updates[2].(map[string]any), "cursor") != 3 {
		t.Fatalf("changes order: %v", updates)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/changes?since=1", nil, authed)
	changes = decodeMap(t, res)
	updates = decodeSlice(t, changes, "updates")
	if len(updates) != 2 || numField(t, updates[0].(map[string]any), "cursor") != 2 || numField(t, changes, "nextCursor") != 3 {
		t.Fatalf("changes since 1: %v", changes)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/changes?since=4", nil, authed)
	if res.Status != http.StatusConflict {
		t.Fatalf("since ahead: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/changes?since=0&limit=1", nil, authed)
	changes = decodeMap(t, res)
	updates = decodeSlice(t, changes, "updates")
	if len(updates) != 1 || numField(t, updates[0].(map[string]any), "cursor") != 1 || numField(t, changes, "nextCursor") != 1 {
		t.Fatalf("changes limit 1: %v", changes)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/changes?since=0&limit=0", nil, authed)
	if len(decodeSlice(t, decodeMap(t, res), "updates")) != 1 {
		t.Fatalf("limit 0 should clamp to 1: %s", res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/changes?since=0&limit=5000", nil, authed)
	if len(decodeSlice(t, decodeMap(t, res), "updates")) != 3 {
		t.Fatalf("large limit: %s", res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/changes?since=-1", nil, authed)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("negative since: %d", res.Status)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/unknown/changes", nil, authed)
	if res.Status != http.StatusNotFound {
		t.Fatalf("unknown outline changes: %d", res.Status)
	}

	// Get update raw bytes + headers.
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/updates/1", nil, authed)
	if res.Status != 200 || string(res.Body) != "hello" {
		t.Fatalf("get update: %d %q", res.Status, res.Body)
	}
	if res.Header.Get("ETag") != `"`+helloSHA+`"` || res.Header.Get("X-Content-Sha256") != helloSHA ||
		res.Header.Get("Cache-Control") != "private, immutable" {
		t.Fatalf("update headers: %v", res.Header)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/updates/99", nil, authed)
	if res.Status != http.StatusNotFound {
		t.Fatalf("missing update: %d", res.Status)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/updates/0", nil, authed)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("invalid cursor: %d", res.Status)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/updates/abc", nil, authed)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("invalid cursor text: %d", res.Status)
	}

	// Batched update range for new-device pulls (one request for a contiguous page).
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/updates?from=1&to=3", nil, authed)
	if res.Status != 200 || string(res.Body) != "helloworldhello" ||
		res.Header.Get("Content-Type") != "application/octet-stream" || res.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("get update range: %d %q headers=%v", res.Status, res.Body, res.Header)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/updates?from=2&to=3", nil, authed)
	if res.Status != 200 || string(res.Body) != "worldhello" {
		t.Fatalf("get partial update range: %d %q", res.Status, res.Body)
	}
	for _, query := range []string{
		"",
		"?from=0&to=2",
		"?from=3&to=1",
		"?from=1&to=201",
		"?from=abc&to=2",
	} {
		res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/updates"+query, nil, authed)
		if res.Status != http.StatusBadRequest {
			t.Fatalf("invalid update range %q: %d %s", query, res.Status, res.Body)
		}
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/updates?from=1&to=99", nil, authed)
	if res.Status != http.StatusConflict {
		t.Fatalf("missing update range: %d %s", res.Status, res.Body)
	}

	// Snapshot lifecycle.
	snap1 := []byte("snapshot-v1")
	snap1SHA := shaHex(snap1)
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/snapshot", nil, authed)
	if res.Status != http.StatusNotFound {
		t.Fatalf("snapshot before put: %d", res.Status)
	}
	res = putSnapshot(t, base, "outline1", "coversCursor=2", snap1, authed)
	if res.Status != 200 || numField(t, decodeMap(t, res), "cursor") != 2 || strField(t, decodeMap(t, res), "sha256") != snap1SHA {
		t.Fatalf("put snapshot: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/snapshot", nil, authed)
	if res.Status != 200 || string(res.Body) != string(snap1) {
		t.Fatalf("get snapshot: %d %q", res.Status, res.Body)
	}
	if res.Header.Get("ETag") != `"`+snap1SHA+`"` || res.Header.Get("X-Content-Sha256") != snap1SHA ||
		res.Header.Get("X-Snapshot-Cursor") != "2" || res.Header.Get("Cache-Control") != "private, immutable" {
		t.Fatalf("snapshot headers: %v", res.Header)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/changes?since=0", nil, authed)
	changes = decodeMap(t, res)
	snapObj := changes["snapshot"].(map[string]any)
	if numField(t, snapObj, "cursor") != 2 || strField(t, snapObj, "sha256") != snap1SHA || numField(t, snapObj, "size") != int64(len(snap1)) {
		t.Fatalf("changes snapshot: %v", changes)
	}
	updates = decodeSlice(t, changes, "updates")
	if len(updates) != 1 || numField(t, updates[0].(map[string]any), "cursor") != 3 || numField(t, changes, "nextCursor") != 3 {
		t.Fatalf("changes after snapshot: %v", changes)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/changes?since=2", nil, authed)
	changes = decodeMap(t, res)
	if changes["snapshot"] != nil || len(decodeSlice(t, changes, "updates")) != 1 {
		t.Fatalf("changes since snapshot cursor: %v", changes)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/updates?from=1&to=2", nil, authed)
	if res.Status != http.StatusConflict {
		t.Fatalf("pruned update range: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/updates?from=3&to=3", nil, authed)
	if res.Status != 200 || string(res.Body) != "hello" {
		t.Fatalf("remaining update range: %d %q", res.Status, res.Body)
	}

	// Snapshot at cursor 3 prunes remaining update.
	snap2 := []byte("snapshot-v2")
	snap2SHA := shaHex(snap2)
	res = putSnapshot(t, base, "outline1", "coversCursor=3", snap2, authed)
	if res.Status != 200 || numField(t, decodeMap(t, res), "cursor") != 3 || strField(t, decodeMap(t, res), "sha256") != snap2SHA {
		t.Fatalf("put snapshot 3: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/changes?since=0", nil, authed)
	changes = decodeMap(t, res)
	if len(decodeSlice(t, changes, "updates")) != 0 || numField(t, changes["snapshot"].(map[string]any), "cursor") != 3 {
		t.Fatalf("changes after second snapshot: %v", changes)
	}
	// Older/equal coversCursor returns existing snapshot, no new blob.
	ignored := []byte("ignored-snapshot")
	res = putSnapshot(t, base, "outline1", "coversCursor=2", ignored, authed)
	if res.Status != 200 || numField(t, decodeMap(t, res), "cursor") != 3 || strField(t, decodeMap(t, res), "sha256") != snap2SHA {
		t.Fatalf("stale snapshot: %d %s", res.Status, res.Body)
	}
	if _, err := os.Stat(mustBlobPath(t, app, shaHex(ignored))); !os.IsNotExist(err) {
		t.Fatalf("stale snapshot left blob: %v", err)
	}
	assertTempEmpty(t, app)

	// Snapshot validation.
	res = putSnapshot(t, base, "outline1", "", snap1, authed)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("missing coversCursor: %d", res.Status)
	}
	res = putSnapshot(t, base, "outline1", "coversCursor=4", snap1, authed)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("coversCursor ahead: %d", res.Status)
	}
	res = putSnapshot(t, base, "outline1", "coversCursor=abc", snap1, authed)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("coversCursor non-numeric: %d", res.Status)
	}
	res = putSnapshot(t, base, "unknown", "coversCursor=0", snap1, authed)
	if res.Status != http.StatusNotFound {
		t.Fatalf("snapshot unknown outline: %d", res.Status)
	}

	// Update/snapshot validation.
	res = putUpdate(t, base, "outline1", "dev_a", 4, []byte{}, authed)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("empty update: %d", res.Status)
	}
	res = putSnapshot(t, base, "outline1", "coversCursor=3", []byte{}, authed)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("empty snapshot: %d", res.Status)
	}
	res = putUpdate(t, base, "bad%20id", "dev_a", 1, hello, authed)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("bad outline id: %d", res.Status)
	}
	res = putUpdate(t, base, "outline1", "bad%20id", 1, hello, authed)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("bad device id: %d", res.Status)
	}
	res = putUpdate(t, base, "outline1", "dev_a", 0, hello, authed)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("seq 0: %d", res.Status)
	}
	res = putUpdate(t, base, "outline1", "dev_a", -1, hello, authed)
	if res.Status != http.StatusBadRequest && res.Status != http.StatusNotFound {
		t.Fatalf("negative seq route: %d", res.Status)
	}
	assertTempEmpty(t, app)

	// JSON body safety on login.
	bigJSON := `{"username":"a","password":"` + strings.Repeat("x", maxJSONBytes) + `"}`
	res = doReq(t, http.MethodPost, base+"/api/auth/login", []byte(bigJSON), map[string]string{"Content-Type": "application/json"})
	if res.Status != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized JSON: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodPost, base+"/api/auth/login", []byte("{bad"), map[string]string{"Content-Type": "application/json"})
	if res.Status != http.StatusBadRequest {
		t.Fatalf("invalid JSON: %d", res.Status)
	}
	res = doReq(t, http.MethodPost, base+"/api/auth/login", []byte("[1]"), map[string]string{"Content-Type": "application/json"})
	if res.Status != http.StatusBadRequest {
		t.Fatalf("non-object JSON: %d", res.Status)
	}

	// Wait endpoint.
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/wait?since=3&timeout=40", nil, authed)
	wait := decodeMap(t, res)
	if res.Status != 200 || wait["changed"] != false || numField(t, wait, "cursor") != 3 || wait["deletedAt"] != nil {
		t.Fatalf("wait timeout: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/wait?since=2&timeout=1000", nil, authed)
	wait = decodeMap(t, res)
	if res.Status != 200 || wait["changed"] != true || numField(t, wait, "cursor") != 3 {
		t.Fatalf("wait immediate: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/unknown/wait?since=0&timeout=10", nil, authed)
	if res.Status != http.StatusNotFound {
		t.Fatalf("wait unknown: %d", res.Status)
	}

	// Live wait is woken by a concurrent update.
	res = putUpdate(t, base, "outline2", "dev_b", 1, []byte("one"), authed)
	if res.Status != 200 {
		t.Fatalf("outline2 update: %d %s", res.Status, res.Body)
	}
	waitDone := make(chan httpResult, 1)
	go func() {
		waitDone <- doReq(t, http.MethodGet, base+"/api/outlines/outline2/wait?since=1&timeout=5000", nil, authed)
	}()
	time.Sleep(60 * time.Millisecond)
	res = putUpdate(t, base, "outline2", "dev_b", 2, []byte("two"), authed)
	if res.Status != 200 {
		t.Fatalf("outline2 update 2: %d %s", res.Status, res.Body)
	}
	select {
	case w := <-waitDone:
		wait = decodeMap(t, w)
		if w.Status != 200 || wait["changed"] != true || numField(t, wait, "cursor") != 2 {
			t.Fatalf("wait wake: %d %s", w.Status, w.Body)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("wait did not wake")
	}

	// Tombstones.
	res = doReq(t, http.MethodDelete, base+"/api/outlines/outline1", nil, authed)
	if res.Status != 200 {
		t.Fatalf("delete outline: %d %s", res.Status, res.Body)
	}
	del := decodeMap(t, res)
	if del["deleted"] != true || numField(t, del, "deletedAt") <= 0 {
		t.Fatalf("delete result: %v", del)
	}
	deletedAt := numField(t, del, "deletedAt")
	res = doReq(t, http.MethodDelete, base+"/api/outlines/outline1", nil, authed)
	del2 := decodeMap(t, res)
	if del2["deleted"] != true || numField(t, del2, "deletedAt") != deletedAt {
		t.Fatalf("idempotent delete: %v", del2)
	}
	res = doReq(t, http.MethodDelete, base+"/api/outlines/does-not-exist", nil, authed)
	unknownDel := decodeMap(t, res)
	if unknownDel["deleted"] != false || unknownDel["deletedAt"] != nil {
		t.Fatalf("unknown delete: %v", unknownDel)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/changes", nil, authed)
	if res.Status != http.StatusGone {
		t.Fatalf("changes on deleted: %d", res.Status)
	}
	res = putUpdate(t, base, "outline1", "dev_a", 5, hello, authed)
	if res.Status != http.StatusGone {
		t.Fatalf("update on deleted: %d", res.Status)
	}
	res = putSnapshot(t, base, "outline1", "coversCursor=3", snap2, authed)
	if res.Status != http.StatusGone {
		t.Fatalf("snapshot on deleted: %d", res.Status)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/outline1/wait?since=999", nil, authed)
	wait = decodeMap(t, res)
	if res.Status != 200 || wait["changed"] != true || wait["deletedAt"] == nil {
		t.Fatalf("wait on deleted: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines", nil, authed)
	outlines = decodeSlice(t, decodeMap(t, res), "outlines")
	if len(outlines) != 2 {
		t.Fatalf("outline list should include tombstone: %v", outlines)
	}
	assertTempEmpty(t, app)
}

func assertTempEmpty(t *testing.T, app *App) {
	t.Helper()
	entries, err := os.ReadDir(app.Blobs.TempDir)
	if err != nil {
		if os.IsNotExist(err) {
			return
		}
		t.Fatal(err)
	}
	if len(entries) != 0 {
		names := make([]string, len(entries))
		for i, e := range entries {
			names[i] = e.Name()
		}
		t.Fatalf("temp uploads left behind: %v", names)
	}
}

func TestIntegrationUploadLimitsAndQuota(t *testing.T) {
	app, ts := setupIntegration(t, func(c *config.Config) {
		c.MaxUpdateBytes = 4
		c.MaxSnapshotBytes = 6
		c.QuotaBytes = 9
	})
	base := ts.URL
	resetState(t, base)
	cookie := mustLogin(t, base, "tester", "test-password", nil)
	authed := map[string]string{"Cookie": cookie}

	// Too large update rejected before creating outline or blob.
	res := putUpdate(t, base, "big", "dev", 1, []byte("12345"), authed)
	if res.Status != http.StatusRequestEntityTooLarge {
		t.Fatalf("update too large: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines", nil, authed)
	if len(decodeSlice(t, decodeMap(t, res), "outlines")) != 0 {
		t.Fatalf("oversized update created outline: %s", res.Body)
	}
	res = putUpdate(t, base, "o", "dev", 1, []byte("1234"), authed)
	if res.Status != 200 {
		t.Fatalf("first update: %d %s", res.Status, res.Body)
	}
	res = putUpdate(t, base, "o", "dev", 2, []byte("abcd"), authed)
	if res.Status != 200 {
		t.Fatalf("second update: %d %s", res.Status, res.Body)
	}
	// Quota exceeded: 8 used + 3 > 9.
	over := []byte("xyz")
	res = putUpdate(t, base, "o", "dev", 3, over, authed)
	if res.Status != http.StatusRequestEntityTooLarge || decodeMap(t, res)["error"] != "storage quota exceeded" {
		t.Fatalf("quota update: %d %s", res.Status, res.Body)
	}
	if _, err := os.Stat(mustBlobPath(t, app, shaHex(over))); !os.IsNotExist(err) {
		t.Fatalf("quota failure left blob: %v", err)
	}
	assertTempEmpty(t, app)
	// Quota rejected did not advance cursor: snapshot over quota too.
	// Snapshot covers 1 (removes size 4), leaves update2 size 4, new snapshot size 6 => 10 > 9.
	snap := []byte("123456")
	res = putSnapshot(t, base, "o", "coversCursor=1", snap, authed)
	if res.Status != http.StatusRequestEntityTooLarge || decodeMap(t, res)["error"] != "storage quota exceeded" {
		t.Fatalf("quota snapshot: %d %s", res.Status, res.Body)
	}
	if _, err := os.Stat(mustBlobPath(t, app, shaHex(snap))); !os.IsNotExist(err) {
		t.Fatalf("quota snapshot left blob: %v", err)
	}
	assertTempEmpty(t, app)
	res = doReq(t, http.MethodGet, base+"/api/outlines/o/changes?since=0", nil, authed)
	changes := decodeMap(t, res)
	if numField(t, changes, "cursor") != 2 || changes["snapshot"] != nil || len(decodeSlice(t, changes, "updates")) != 2 {
		t.Fatalf("rollback state after quota failures: %v", changes)
	}

	// Snapshot too large (7 > 6) and chunked body enforcement.
	res = putSnapshot(t, base, "o", "coversCursor=1", []byte("1234567"), authed)
	if res.Status != http.StatusRequestEntityTooLarge {
		t.Fatalf("snapshot too large: %d %s", res.Status, res.Body)
	}
	// Chunked (unknown Content-Length) request still limited.
	pr, pw := io.Pipe()
	go func() {
		_, _ = pw.Write([]byte("1234567"))
		_ = pw.Close()
	}()
	req, err := http.NewRequest(http.MethodPut, base+"/api/outlines/o/updates/dev/4", pr)
	if err != nil {
		t.Fatal(err)
	}
	req.ContentLength = -1
	req.Header.Set("Cookie", cookie)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("chunked too large: %d", resp.StatusCode)
	}
	assertTempEmpty(t, app)

	// A snapshot that fits is accepted.
	// Remove update1 with covers=1 would be 10; instead covers=2 removes both updates (8), snapshot 6 <= 9.
	res = putSnapshot(t, base, "o", "coversCursor=2", []byte("123456"), authed)
	if res.Status != 200 {
		t.Fatalf("fitting snapshot: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/o/changes?since=0", nil, authed)
	changes = decodeMap(t, res)
	if changes["snapshot"] == nil || len(decodeSlice(t, changes, "updates")) != 0 {
		t.Fatalf("after fitting snapshot: %v", changes)
	}
}

func TestIntegrationTestModeResetAndDump(t *testing.T) {
	app, ts := setupIntegration(t, nil)
	base := ts.URL
	resetState(t, base)

	res := doReq(t, http.MethodGet, base+"/__dump", nil, nil)
	dump := decodeMap(t, res)
	if len(decodeSlice(t, dump, "outlines")) != 0 || len(decodeSlice(t, dump, "updates")) != 0 ||
		len(decodeSlice(t, dump, "snapshots")) != 0 || len(dump["blobs"].(map[string]any)) != 0 {
		t.Fatalf("empty dump: %v", dump)
	}

	cookie := mustLogin(t, base, "tester", "test-password", nil)
	data := []byte("dump-bytes")
	res = putUpdate(t, base, "o", "dev", 1, data, map[string]string{"Cookie": cookie})
	if res.Status != 200 {
		t.Fatalf("update: %d %s", res.Status, res.Body)
	}
	data2 := []byte("dump-bytes-2")
	res = putUpdate(t, base, "o", "dev", 2, data2, map[string]string{"Cookie": cookie})
	if res.Status != 200 {
		t.Fatalf("update 2: %d %s", res.Status, res.Body)
	}
	res = putSnapshot(t, base, "o", "coversCursor=1", []byte("snap"), map[string]string{"Cookie": cookie})
	if res.Status != 200 {
		t.Fatalf("snapshot: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/__dump", nil, nil)
	dump = decodeMap(t, res)
	outlines := decodeSlice(t, dump, "outlines")
	updates := decodeSlice(t, dump, "updates")
	snapshots := decodeSlice(t, dump, "snapshots")
	if len(outlines) != 1 || len(updates) != 1 || len(snapshots) != 1 {
		t.Fatalf("dump contents: outlines=%v updates=%v snapshots=%v", outlines, updates, snapshots)
	}
	o := outlines[0].(map[string]any)
	if strField(t, o, "id") != "o" || strField(t, o, "userId") == "" || numField(t, o, "cursor") != 2 || o["deletedAt"] != nil {
		t.Fatalf("dump outline: %v", o)
	}
	if u := updates[0].(map[string]any); numField(t, u, "cursor") != 2 || strField(t, u, "sha256") != shaHex(data2) {
		t.Fatalf("dump update: %v", u)
	}
	sha := shaHex(data2)
	blobMap := dump["blobs"].(map[string]any)
	encoded, ok := blobMap[sha].(string)
	if !ok {
		t.Fatalf("dump missing blob %s: %v", sha, blobMap)
	}
	decoded, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || string(decoded) != string(data2) {
		t.Fatalf("dump blob decode: %q %v", decoded, err)
	}
	if _, hasSnapBlob := blobMap[shaHex([]byte("snap"))]; !hasSnapBlob {
		t.Fatalf("dump missing snapshot blob: %v", blobMap)
	}

	// Test reset clears blobs, data, and seeds tester.
	resetState(t, base)
	res = doReq(t, http.MethodGet, base+"/__dump", nil, nil)
	dump = decodeMap(t, res)
	if len(decodeSlice(t, dump, "outlines")) != 0 || len(dump["blobs"].(map[string]any)) != 0 {
		t.Fatalf("dump after reset: %v", dump)
	}
	if _, err := os.Stat(mustBlobPath(t, app, sha)); !os.IsNotExist(err) {
		t.Fatalf("reset should clear blobs: %v", err)
	}
	if _, err := os.Stat(mustBlobPath(t, app, shaHex([]byte("snap")))); !os.IsNotExist(err) {
		t.Fatalf("reset should clear snapshot blob: %v", err)
	}
	// Seeded tester can log in again.
	mustLogin(t, base, "tester", "test-password", nil)
}

func TestIntegrationPurgeExpiredAndOrphanBlobs(t *testing.T) {
	app, ts := setupIntegration(t, func(c *config.Config) { c.TombstoneDays = 1 })
	base := ts.URL
	ctx := context.Background()
	resetState(t, base)
	cookie := mustLogin(t, base, "tester", "test-password", nil)
	authed := map[string]string{"Cookie": cookie}

	shared := []byte("purge-shared")
	res := putUpdate(t, base, "p1", "dev", 1, shared, authed)
	if res.Status != 200 {
		t.Fatalf("p1 update: %d %s", res.Status, res.Body)
	}
	res = putUpdate(t, base, "p2", "dev", 1, shared, authed)
	if res.Status != 200 {
		t.Fatalf("p2 update: %d %s", res.Status, res.Body)
	}
	unique := []byte("purge-unique")
	res = putUpdate(t, base, "p1", "dev", 2, unique, authed)
	if res.Status != 200 {
		t.Fatalf("p1 unique update: %d %s", res.Status, res.Body)
	}
	sharedSHA := shaHex(shared)
	uniqueSHA := shaHex(unique)
	for _, id := range []string{"p1", "p2"} {
		res = doReq(t, http.MethodDelete, base+"/api/outlines/"+id, nil, authed)
		if res.Status != 200 {
			t.Fatalf("delete %s: %d %s", id, res.Status, res.Body)
		}
	}
	// Force both tombstones past retention.
	if _, err := app.Store.Pool.Exec(ctx, "UPDATE outlines SET purge_after = 1"); err != nil {
		t.Fatal(err)
	}
	outlines, removed, err := store.PurgeExpired(ctx, app.Store, app.Blobs, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if outlines != 2 {
		t.Fatalf("purged outlines = %d", outlines)
	}
	if _, err := os.Stat(mustBlobPath(t, app, sharedSHA)); !os.IsNotExist(err) {
		t.Fatalf("shared blob should be removed once no refs: %v", err)
	}
	if _, err := os.Stat(mustBlobPath(t, app, uniqueSHA)); !os.IsNotExist(err) {
		t.Fatalf("unique blob should be removed: %v", err)
	}
	if removed < 2 {
		t.Fatalf("expected at least 2 removed blobs, got %d", removed)
	}
	var outlineCount int
	if err := app.Store.Pool.QueryRow(ctx, "SELECT COUNT(*) FROM outlines").Scan(&outlineCount); err != nil {
		t.Fatal(err)
	}
	if outlineCount != 0 {
		t.Fatalf("outline rows remain: %d", outlineCount)
	}

	// Old unreferenced orphan blob is swept by purge too.
	orphanSHA, _, err := app.Blobs.PutBytes([]byte("orphan-blob"))
	if err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-2 * time.Hour)
	if err := os.Chtimes(mustBlobPath(t, app, orphanSHA), old, old); err != nil {
		t.Fatal(err)
	}
	_, removed, err = store.PurgeExpired(ctx, app.Store, app.Blobs, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if removed != 1 {
		t.Fatalf("orphan sweep removed=%d", removed)
	}
	if _, err := os.Stat(mustBlobPath(t, app, orphanSHA)); !os.IsNotExist(err) {
		t.Fatalf("orphan blob should be removed: %v", err)
	}
}
