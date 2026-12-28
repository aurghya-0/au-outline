package server

import (
	"context"
	"net/http"
	"testing"
)

func TestIntegrationAdminAccessAndInsights(t *testing.T) {
	app, ts := setupIntegration(t, nil)
	base := ts.URL
	ctx := context.Background()
	resetState(t, base)

	testerCookie := mustLogin(t, base, "tester", "test-password", nil)
	tester := map[string]string{"Cookie": testerCookie}
	aliceCookie := signupUser(t, base, "alice", "alice-password-1")
	alice := map[string]string{"Cookie": aliceCookie}

	// Normal user: admin endpoints are forbidden; unauthenticated is 401; device token is 403.
	res := doReq(t, http.MethodGet, base+"/api/admin/overview", nil, nil)
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("unauth admin overview: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/admin/overview", nil, alice)
	if res.Status != http.StatusForbidden || decodeMap(t, res)["error"] != "admin access required" {
		t.Fatalf("normal user admin overview: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPost, base+"/api/auth/device-token", map[string]any{
		"username": "alice", "password": "alice-password-1", "deviceName": "Laptop",
	}, nil)
	if res.Status != http.StatusCreated {
		t.Fatalf("device token: %d %s", res.Status, res.Body)
	}
	aliceToken := strField(t, decodeMap(t, res), "token")
	bearer := map[string]string{"Authorization": "Bearer " + aliceToken}
	res = doReq(t, http.MethodGet, base+"/api/admin/overview", nil, bearer)
	if res.Status != http.StatusForbidden || decodeMap(t, res)["error"] != "web session required" {
		t.Fatalf("device token admin overview: %d %s", res.Status, res.Body)
	}

	// Seed usage data for alice and create a second normal user bob.
	hello := []byte("hello-admin-insights")
	if res := putUpdate(t, base, "outline-admin", "dev_a", 1, hello, alice); res.Status != http.StatusOK {
		t.Fatalf("alice update: %d %s", res.Status, res.Body)
	}
	if res := putSnapshot(t, base, "outline-admin", "coversCursor=1", hello, alice); res.Status != http.StatusOK {
		t.Fatalf("alice snapshot: %d %s", res.Status, res.Body)
	}
	more := []byte("more-admin")
	if res := putUpdate(t, base, "outline-admin", "dev_a", 2, more, alice); res.Status != http.StatusOK {
		t.Fatalf("alice update 2: %d %s", res.Status, res.Body)
	}
	signupUser(t, base, "bob", "bob-password-1")
	// Put a known blob on disk for disk totals (not referenced; just verifies walk).
	if _, _, err := app.Blobs.PutBytes([]byte("disk-blob")); err != nil {
		t.Fatal(err)
	}

	res = doReq(t, http.MethodGet, base+"/api/admin/overview", nil, tester)
	if res.Status != http.StatusOK {
		t.Fatalf("superadmin overview: %d %s", res.Status, res.Body)
	}
	overview := decodeMap(t, res)
	server := overview["server"].(map[string]any)
	if numField(t, server, "userCount") != 3 || numField(t, server, "activeUserCount") != 3 || numField(t, server, "disabledUserCount") != 0 {
		t.Fatalf("server user counts: %v", server)
	}
	if numField(t, server, "superadminCount") != 1 || numField(t, server, "adminCount") != 1 {
		t.Fatalf("server role counts: %v", server)
	}
	if numField(t, server, "totalOutlineCount") != 1 || numField(t, server, "totalDeletedOutlines") != 0 {
		t.Fatalf("server outline counts: %v", server)
	}
	// Snapshot covers cursor 1 (pruning the first update); update 2 remains.
	expectedSnapshot := int64(len(hello))
	expectedUpdate := int64(len(more))
	expectedLogical := expectedSnapshot + expectedUpdate
	if numField(t, server, "totalStorageBytes") != expectedLogical ||
		numField(t, server, "totalUpdateBytes") != expectedUpdate ||
		numField(t, server, "totalSnapshotBytes") != expectedSnapshot {
		t.Fatalf("server storage totals: %v", server)
	}
	if numField(t, server, "totalSessionCount") < 3 {
		t.Fatalf("server sessions: %v", server)
	}
	if numField(t, server, "totalDeviceCount") < 1 {
		t.Fatalf("server devices: %v", server)
	}
	if numField(t, server, "blobDiskBytes") <= 0 || numField(t, server, "blobFileCount") < 1 {
		t.Fatalf("server blob disk usage: %v", server)
	}
	if server["signupEnabled"] != true || numField(t, server, "quotaBytes") <= 0 {
		t.Fatalf("server config fields: %v", server)
	}

	users := decodeSlice(t, overview, "users")
	var aliceRow map[string]any
	for _, raw := range users {
		u := raw.(map[string]any)
		if u["username"] == "alice" {
			aliceRow = u
		}
	}
	if aliceRow == nil {
		t.Fatalf("alice missing from overview: %v", users)
	}
	if strField(t, aliceRow, "role") != "user" {
		t.Fatalf("alice role: %v", aliceRow)
	}
	if numField(t, aliceRow, "storageBytes") != expectedLogical ||
		numField(t, aliceRow, "updateCount") != 1 || numField(t, aliceRow, "snapshotCount") != 1 ||
		numField(t, aliceRow, "outlineCount") != 1 {
		t.Fatalf("alice storage/outline stats: %v", aliceRow)
	}
	if numField(t, aliceRow, "activeSessionCount") != 1 || numField(t, aliceRow, "activeDeviceCount") != 1 {
		t.Fatalf("alice session/device stats: %v", aliceRow)
	}
	if aliceRow["lastActiveAt"] == nil {
		t.Fatalf("alice last activity missing: %v", aliceRow)
	}

	// Promote alice to admin: she can read insights but cannot mutate.
	res = doJSON(t, http.MethodPatch, base+"/api/admin/users/"+strField(t, aliceRow, "id")+"/role",
		map[string]any{"role": "admin"}, tester)
	if res.Status != http.StatusOK || decodeMap(t, res)["role"] != "admin" {
		t.Fatalf("promote alice admin: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/admin/overview", nil, alice)
	if res.Status != http.StatusOK {
		t.Fatalf("admin overview: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPatch, base+"/api/admin/users/"+strField(t, aliceRow, "id")+"/role",
		map[string]any{"role": "superadmin"}, alice)
	if res.Status != http.StatusForbidden || decodeMap(t, res)["error"] != "superadmin access required" {
		t.Fatalf("admin mutate: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodPost, base+"/api/admin/users/"+strField(t, aliceRow, "id")+"/disable", nil, alice)
	if res.Status != http.StatusForbidden {
		t.Fatalf("admin disable: %d %s", res.Status, res.Body)
	}

	// Invalid role / unknown user / self protection.
	res = doJSON(t, http.MethodPatch, base+"/api/admin/users/"+strField(t, aliceRow, "id")+"/role",
		map[string]any{"role": "root"}, tester)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("invalid role: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPatch, base+"/api/admin/users/usr_missing/role",
		map[string]any{"role": "admin"}, tester)
	if res.Status != http.StatusNotFound {
		t.Fatalf("missing user role: %d %s", res.Status, res.Body)
	}
	var testerID string
	if err := app.Store.Pool.QueryRow(ctx, "SELECT id FROM users WHERE username = 'tester'").Scan(&testerID); err != nil {
		t.Fatal(err)
	}
	res = doJSON(t, http.MethodPatch, base+"/api/admin/users/"+testerID+"/role",
		map[string]any{"role": "admin"}, tester)
	if res.Status != http.StatusConflict || decodeMap(t, res)["error"] != "cannot change your own role" {
		t.Fatalf("self role: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodPost, base+"/api/admin/users/"+testerID+"/disable", nil, tester)
	if res.Status != http.StatusConflict || decodeMap(t, res)["error"] != "cannot disable your own account" {
		t.Fatalf("self disable: %d %s", res.Status, res.Body)
	}

	// Disable alice: sessions and devices are revoked, login fails; enable restores login.
	res = doReq(t, http.MethodPost, base+"/api/admin/users/"+strField(t, aliceRow, "id")+"/disable", nil, tester)
	if res.Status != http.StatusOK || decodeMap(t, res)["disabled"] != true {
		t.Fatalf("disable alice: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, alice)
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("disabled alice session: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/auth/me", nil, bearer)
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("disabled alice device: %d %s", res.Status, res.Body)
	}
	_, res = login(t, base, "alice", "alice-password-1", nil)
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("disabled alice login: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodPost, base+"/api/admin/users/"+strField(t, aliceRow, "id")+"/enable", nil, tester)
	if res.Status != http.StatusOK || decodeMap(t, res)["disabled"] != false {
		t.Fatalf("enable alice: %d %s", res.Status, res.Body)
	}
	_, res = login(t, base, "alice", "alice-password-1", nil)
	if res.Status != http.StatusOK {
		t.Fatalf("enabled alice login: %d %s", res.Status, res.Body)
	}

	// Promote alice to superadmin via tester, then demote tester; alice is now the only superadmin.
	res = doJSON(t, http.MethodPatch, base+"/api/admin/users/"+strField(t, aliceRow, "id")+"/role",
		map[string]any{"role": "superadmin"}, tester)
	if res.Status != http.StatusOK {
		t.Fatalf("promote alice superadmin: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPatch, base+"/api/admin/users/"+testerID+"/role",
		map[string]any{"role": "admin"}, tester)
	// Tester is still superadmin in her own session; self-demotion is blocked; create a second login? use alice.
	if res.Status != http.StatusConflict {
		t.Fatalf("self demote should fail: %d %s", res.Status, res.Body)
	}
	// Alice (superadmin) demotes tester, then cannot demote herself (last superadmin).
	aliceCookie2 := mustLogin(t, base, "alice", "alice-password-1", nil)
	alice2 := map[string]string{"Cookie": aliceCookie2}
	res = doJSON(t, http.MethodPatch, base+"/api/admin/users/"+testerID+"/role",
		map[string]any{"role": "admin"}, alice2)
	if res.Status != http.StatusOK {
		t.Fatalf("alice demote tester: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPatch, base+"/api/admin/users/"+strField(t, aliceRow, "id")+"/role",
		map[string]any{"role": "admin"}, alice2)
	if res.Status != http.StatusConflict || decodeMap(t, res)["error"] != "cannot change your own role" {
		t.Fatalf("last superadmin self demote: %d %s", res.Status, res.Body)
	}
	// Promote bob and let him demote alice; only bob remains a superadmin.
	var bobID string
	if err := app.Store.Pool.QueryRow(ctx, "SELECT id FROM users WHERE username = 'bob'").Scan(&bobID); err != nil {
		t.Fatal(err)
	}
	res = doJSON(t, http.MethodPatch, base+"/api/admin/users/"+bobID+"/role",
		map[string]any{"role": "superadmin"}, alice2)
	if res.Status != http.StatusOK {
		t.Fatalf("promote bob superadmin: %d %s", res.Status, res.Body)
	}
	bobSuperCookie := mustLogin(t, base, "bob", "bob-password-1", nil)
	bobSuper := map[string]string{"Cookie": bobSuperCookie}
	res = doReq(t, http.MethodPost, base+"/api/admin/users/"+bobID+"/disable", nil, bobSuper)
	if res.Status != http.StatusConflict || decodeMap(t, res)["error"] != "cannot disable your own account" {
		t.Fatalf("bob self disable: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPatch, base+"/api/admin/users/"+strField(t, aliceRow, "id")+"/role",
		map[string]any{"role": "user"}, bobSuper)
	if res.Status != http.StatusOK {
		t.Fatalf("bob demote alice: %d %s", res.Status, res.Body)
	}
	// Bob is now the only superadmin; disabling a non-superadmin admin still works.
	res = doReq(t, http.MethodPost, base+"/api/admin/users/"+testerID+"/disable", nil, bobSuper)
	if res.Status != http.StatusOK {
		t.Fatalf("disable admin by superadmin: %d %s", res.Status, res.Body)
	}
}
