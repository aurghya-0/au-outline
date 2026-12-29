package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"au-outline-sync/internal/config"

	"github.com/coder/websocket"
)

func meUserID(t *testing.T, base, cookie string) string {
	t.Helper()
	res := doReq(t, http.MethodGet, base+"/api/auth/me", nil, map[string]string{"Cookie": cookie})
	if res.Status != http.StatusOK {
		t.Fatalf("me failed: %d %s", res.Status, res.Body)
	}
	user := decodeMap(t, res)["user"].(map[string]any)
	return strField(t, user, "id")
}

func liveTicketFor(t *testing.T, base, outline, cookie string) string {
	t.Helper()
	res := doReq(t, http.MethodPost, base+"/api/outlines/"+outline+"/live-ticket", nil, map[string]string{"Cookie": cookie})
	if res.Status != http.StatusOK {
		t.Fatalf("live ticket failed: %d %s", res.Status, res.Body)
	}
	m := decodeMap(t, res)
	if strField(t, m, "ticket") == "" || m["expiresAt"] == nil {
		t.Fatalf("invalid live ticket body: %v", m)
	}
	return strField(t, m, "ticket")
}

func dialLive(t *testing.T, base, outline, ticket string) *websocket.Conn {
	t.Helper()
	wsBase := strings.Replace(strings.Replace(base, "http://", "ws://", 1), "https://", "wss://", 1)
	wsURL := wsBase + "/api/outlines/" + outline + "/live?ticket=" + url.QueryEscape(ticket)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("dial live failed: %v", err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	return conn
}

func readLiveMessage(t *testing.T, conn *websocket.Conn) map[string]any {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read live message: %v", err)
	}
	var m map[string]any
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatalf("decode live message %q: %v", data, err)
	}
	return m
}

func readLiveType(t *testing.T, conn *websocket.Conn, want string) map[string]any {
	t.Helper()
	for range 8 {
		m := readLiveMessage(t, conn)
		if m["type"] == want {
			return m
		}
	}
	t.Fatalf("did not receive live message type %q", want)
	return nil
}

func writeLive(t *testing.T, conn *websocket.Conn, payload any) {
	t.Helper()
	data, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Write(ctx, websocket.MessageText, data); err != nil {
		t.Fatalf("write live message: %v", err)
	}
}

func TestIntegrationSharedOutlineMembershipACL(t *testing.T) {
	_, ts := setupIntegration(t, nil)
	base := ts.URL
	resetState(t, base)
	cookieAlice := signupUser(t, base, "alice", "alice-password-1")
	cookieBob := signupUser(t, base, "bob", "bob-password-1")
	cookieCarol := signupUser(t, base, "carol", "carol-password-1")
	alice := map[string]string{"Cookie": cookieAlice}
	bob := map[string]string{"Cookie": cookieBob}
	carol := map[string]string{"Cookie": cookieCarol}
	bobID := meUserID(t, base, cookieBob)
	carolID := meUserID(t, base, cookieCarol)

	doc := "shared-doc"
	res := putUpdate(t, base, doc, "dev_a", 1, []byte("one"), alice)
	if res.Status != 200 {
		t.Fatalf("alice create: %d %s", res.Status, res.Body)
	}
	// Non-members can't read, list, write or discover the outline.
	if res := doReq(t, http.MethodGet, base+"/api/outlines/"+doc+"/changes?since=0", nil, bob); res.Status != http.StatusNotFound {
		t.Fatalf("bob read non-member: %d %s", res.Status, res.Body)
	}
	if res := putUpdate(t, base, doc, "dev_b", 1, []byte("two"), bob); res.Status != http.StatusNotFound {
		t.Fatalf("bob write non-member: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodGet, base+"/api/outlines", nil, bob); len(decodeSlice(t, decodeMap(t, res), "outlines")) != 0 {
		t.Fatalf("bob list should not include non-member outline: %s", res.Body)
	}
	if res := doReq(t, http.MethodDelete, base+"/api/outlines/"+doc, nil, bob); res.Status != http.StatusNotFound {
		t.Fatalf("bob delete non-member: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodGet, base+"/api/outlines/"+doc+"/members", nil, bob); res.Status != http.StatusNotFound {
		t.Fatalf("bob list members non-member: %d %s", res.Status, res.Body)
	}

	// Alice adds Bob as editor.
	res = doJSON(t, http.MethodPost, base+"/api/outlines/"+doc+"/members", map[string]any{"username": "bob", "role": "editor"}, alice)
	if res.Status != http.StatusCreated || decodeMap(t, res)["member"].(map[string]any)["role"] != "editor" {
		t.Fatalf("add bob editor: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPost, base+"/api/outlines/"+doc+"/members", map[string]any{"username": "bob", "role": "editor"}, alice)
	if res.Status != http.StatusConflict {
		t.Fatalf("duplicate member: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPost, base+"/api/outlines/"+doc+"/members", map[string]any{"username": "nobody", "role": "editor"}, alice)
	if res.Status != http.StatusNotFound {
		t.Fatalf("unknown member: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPost, base+"/api/outlines/"+doc+"/members", map[string]any{"username": "carol", "role": "owner"}, alice)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("grant owner role: %d %s", res.Status, res.Body)
	}

	// Bob sees role/owner metadata and can edit.
	res = doReq(t, http.MethodGet, base+"/api/outlines", nil, bob)
	outlines := decodeSlice(t, decodeMap(t, res), "outlines")
	if len(outlines) != 1 {
		t.Fatalf("bob shared list: %v", outlines)
	}
	entry := outlines[0].(map[string]any)
	if strField(t, entry, "role") != "editor" || strField(t, entry, "ownerName") != "alice" || strField(t, entry, "ownerId") == "" {
		t.Fatalf("shared list metadata: %v", entry)
	}
	res = putUpdate(t, base, doc, "dev_b", 1, []byte("two"), bob)
	if res.Status != 200 || numField(t, decodeMap(t, res), "cursor") != 2 {
		t.Fatalf("bob editor update: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodDelete, base+"/api/outlines/"+doc, nil, bob); res.Status != http.StatusForbidden {
		t.Fatalf("editor delete should be forbidden: %d %s", res.Status, res.Body)
	}
	if res := doJSON(t, http.MethodPatch, base+"/api/outlines/"+doc+"/members/"+carolID, map[string]any{"role": "viewer"}, bob); res.Status != http.StatusForbidden {
		t.Fatalf("editor add member: %d %s", res.Status, res.Body)
	}
	if res := doJSON(t, http.MethodPost, base+"/api/outlines/"+doc+"/members", map[string]any{"username": "carol", "role": "viewer"}, alice); res.Status != http.StatusCreated {
		t.Fatalf("add carol viewer: %d %s", res.Status, res.Body)
	}
	if res := putUpdate(t, base, doc, "dev_c", 1, []byte("three"), carol); res.Status != http.StatusForbidden {
		t.Fatalf("viewer update should be forbidden: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodGet, base+"/api/outlines/"+doc+"/updates/1", nil, carol); res.Status != 200 {
		t.Fatalf("viewer read update: %d %s", res.Status, res.Body)
	}

	// Owner demotes Bob to viewer; writes are now rejected but reads work.
	res = doJSON(t, http.MethodPatch, base+"/api/outlines/"+doc+"/members/"+bobID, map[string]any{"role": "viewer"}, alice)
	if res.Status != 200 || decodeMap(t, res)["member"].(map[string]any)["role"] != "viewer" {
		t.Fatalf("demote bob: %d %s", res.Status, res.Body)
	}
	if res := putUpdate(t, base, doc, "dev_b", 2, []byte("nope"), bob); res.Status != http.StatusForbidden {
		t.Fatalf("demoted viewer update: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodGet, base+"/api/outlines/"+doc+"/changes?since=0", nil, bob); res.Status != 200 {
		t.Fatalf("viewer changes: %d %s", res.Status, res.Body)
	}

	// Members can leave; removed members lose access.
	res = doReq(t, http.MethodDelete, base+"/api/outlines/"+doc+"/members/me", nil, bob)
	if res.Status != http.StatusNoContent {
		t.Fatalf("bob leave: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodGet, base+"/api/outlines/"+doc+"/changes?since=0", nil, bob); res.Status != http.StatusNotFound {
		t.Fatalf("bob after leave: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodDelete, base+"/api/outlines/"+doc+"/members/"+carolID, nil, alice)
	if res.Status != http.StatusNoContent {
		t.Fatalf("alice remove carol: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodGet, base+"/api/outlines/"+doc+"/members", nil, carol); res.Status != http.StatusNotFound {
		t.Fatalf("carol after removal: %d %s", res.Status, res.Body)
	}

	// Owner deletion leaves a tombstone visible to remaining members.
	res = doJSON(t, http.MethodPost, base+"/api/outlines/"+doc+"/members", map[string]any{"username": "bob", "role": "viewer"}, alice)
	if res.Status != http.StatusCreated {
		t.Fatalf("re-add bob: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodDelete, base+"/api/outlines/"+doc, nil, alice)
	if res.Status != 200 {
		t.Fatalf("alice delete: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines", nil, bob)
	deletedEntry := decodeSlice(t, decodeMap(t, res), "outlines")[0].(map[string]any)
	if deletedEntry["deletedAt"] == nil {
		t.Fatalf("bob should see tombstone: %v", deletedEntry)
	}
	if res := doReq(t, http.MethodGet, base+"/api/outlines/"+doc+"/changes?since=0", nil, bob); res.Status != http.StatusGone {
		t.Fatalf("changes after delete: %d %s", res.Status, res.Body)
	}
}

func TestIntegrationSharedQuotaAttributedToOwner(t *testing.T) {
	_, ts := setupIntegration(t, func(cfg *config.Config) {
		cfg.QuotaBytes = 10
	})
	base := ts.URL
	resetState(t, base)
	cookieAlice := signupUser(t, base, "alice", "alice-password-1")
	cookieBob := signupUser(t, base, "bob", "bob-password-1")
	alice := map[string]string{"Cookie": cookieAlice}
	bob := map[string]string{"Cookie": cookieBob}
	if res := putUpdate(t, base, "quota-doc", "dev_a", 1, []byte("12345"), alice); res.Status != 200 {
		t.Fatalf("owner create: %d %s", res.Status, res.Body)
	}
	if res := doJSON(t, http.MethodPost, base+"/api/outlines/quota-doc/members", map[string]any{"username": "bob", "role": "editor"}, alice); res.Status != http.StatusCreated {
		t.Fatalf("add bob: %d %s", res.Status, res.Body)
	}
	if res := putUpdate(t, base, "quota-doc", "dev_b", 1, []byte("123456"), bob); res.Status != http.StatusRequestEntityTooLarge {
		t.Fatalf("shared upload over owner quota: %d %s", res.Status, res.Body)
	}
	if res := putUpdate(t, base, "quota-doc", "dev_b", 1, []byte("12345"), bob); res.Status != 200 {
		t.Fatalf("shared upload within quota: %d %s", res.Status, res.Body)
	}
}

func TestIntegrationLiveWebSocketPresenceAndRevocation(t *testing.T) {
	_, ts := setupIntegration(t, nil)
	base := ts.URL
	resetState(t, base)
	cookieAlice := signupUser(t, base, "alice", "alice-password-1")
	cookieBob := signupUser(t, base, "bob", "bob-password-1")
	alice := map[string]string{"Cookie": cookieAlice}
	bob := map[string]string{"Cookie": cookieBob}
	bobID := meUserID(t, base, cookieBob)
	doc := "live-doc"
	if res := putUpdate(t, base, doc, "dev_a", 1, []byte("one"), alice); res.Status != 200 {
		t.Fatalf("create live doc: %d %s", res.Status, res.Body)
	}
	if res := doJSON(t, http.MethodPost, base+"/api/outlines/"+doc+"/members", map[string]any{"username": "bob", "role": "editor"}, alice); res.Status != http.StatusCreated {
		t.Fatalf("add bob: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodPost, base+"/api/outlines/"+doc+"/live-ticket", nil, bob); res.Status != http.StatusOK {
		t.Fatalf("bob ticket: %d %s", res.Status, res.Body)
	}
	aliceTicket := liveTicketFor(t, base, doc, cookieAlice)
	bobTicket := liveTicketFor(t, base, doc, cookieBob)

	aliceConn := dialLive(t, base, doc, aliceTicket)
	bobConn := dialLive(t, base, doc, bobTicket)
	aliceWelcome := readLiveMessage(t, aliceConn)
	bobWelcome := readLiveMessage(t, bobConn)
	if aliceWelcome["type"] != "welcome" || aliceWelcome["clientId"] == "" || bobWelcome["type"] != "welcome" {
		t.Fatalf("welcome messages: %v %v", aliceWelcome, bobWelcome)
	}
	if aliceWelcome["role"] != "owner" || bobWelcome["role"] != "editor" {
		t.Fatalf("welcome roles: %v %v", aliceWelcome, bobWelcome)
	}

	// Tickets are single use.
	wsBase := strings.Replace(base, "http://", "ws://", 1)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	_, resp, err := websocket.Dial(ctx, wsBase+"/api/outlines/"+doc+"/live?ticket="+url.QueryEscape(aliceTicket), nil)
	cancel()
	if err == nil || resp == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("reused ticket should be rejected: err=%v resp=%v", err, resp)
	}

	writeLive(t, aliceConn, map[string]any{"type": "presence", "nodeId": "row-1", "anchor": 2, "focus": 2, "view": "outline"})
	presence := readLiveType(t, bobConn, "presence")
	if presence["username"] != "alice" || presence["nodeId"] != "row-1" || presence["userId"] == "" {
		t.Fatalf("relayed presence: %v", presence)
	}
	writeLive(t, bobConn, map[string]any{"type": "presence", "nodeId": "row-2", "anchor": 1, "focus": 4, "view": "outline"})
	presence = readLiveType(t, aliceConn, "presence")
	if presence["username"] != "bob" || presence["nodeId"] != "row-2" || presence["focus"].(float64) != 4 {
		t.Fatalf("relayed bob presence: %v", presence)
	}

	// Commits wake live sockets immediately.
	if res := putUpdate(t, base, doc, "dev_a", 2, []byte("two"), alice); res.Status != 200 {
		t.Fatalf("update for live notify: %d %s", res.Status, res.Body)
	}
	update := readLiveType(t, bobConn, "update")
	if numField(t, update, "cursor") != 2 {
		t.Fatalf("live update cursor: %v", update)
	}
	_ = readLiveType(t, aliceConn, "update")

	// Removing Bob revokes his socket and broadcasts left to Alice.
	if res := doReq(t, http.MethodDelete, base+"/api/outlines/"+doc+"/members/"+bobID, nil, alice); res.Status != http.StatusNoContent {
		t.Fatalf("remove bob: %d %s", res.Status, res.Body)
	}
	if msg := readLiveType(t, bobConn, "revoked"); msg["type"] != "revoked" {
		t.Fatalf("bob revoked message: %v", msg)
	}
	if msg := readLiveType(t, aliceConn, "left"); msg["type"] != "left" {
		t.Fatalf("alice left message: %v", msg)
	}
	if res := doReq(t, http.MethodGet, base+"/api/outlines/"+doc+"/changes?since=0", nil, bob); res.Status != http.StatusNotFound {
		t.Fatalf("revoked bob changes: %d %s", res.Status, res.Body)
	}

	// Re-add Bob as viewer: role updates flow over live and writes are forbidden.
	if res := doJSON(t, http.MethodPost, base+"/api/outlines/"+doc+"/members", map[string]any{"username": "bob", "role": "viewer"}, alice); res.Status != http.StatusCreated {
		t.Fatalf("re-add bob: %d %s", res.Status, res.Body)
	}
	bobConn2 := dialLive(t, base, doc, liveTicketFor(t, base, doc, cookieBob))
	bobWelcome2 := readLiveMessage(t, bobConn2)
	if bobWelcome2["role"] != "viewer" {
		t.Fatalf("viewer welcome role: %v", bobWelcome2)
	}
	if res := putUpdate(t, base, doc, "dev_b", 1, []byte("forbidden"), bob); res.Status != http.StatusForbidden {
		t.Fatalf("viewer live write: %d %s", res.Status, res.Body)
	}

	// Owner deletion notifies and closes live rooms.
	if res := doReq(t, http.MethodDelete, base+"/api/outlines/"+doc, nil, alice); res.Status != 200 {
		t.Fatalf("delete live doc: %d %s", res.Status, res.Body)
	}
	if msg := readLiveType(t, bobConn2, "deleted"); msg["type"] != "deleted" {
		t.Fatalf("bob deleted message: %v", msg)
	}
	if msg := readLiveType(t, aliceConn, "deleted"); msg["type"] != "deleted" {
		t.Fatalf("alice deleted message: %v", msg)
	}
}
