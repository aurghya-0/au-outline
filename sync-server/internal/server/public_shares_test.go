package server

import (
	"net/http"
	"os"
	"testing"

	"au-outline-sync/internal/config"
	"au-outline-sync/internal/store"
)

func TestIntegrationPublicNodeShareLifecycle(t *testing.T) {
	app, ts := setupIntegration(t, nil)
	base := ts.URL
	resetState(t, base)
	aliceCookie := signupUser(t, base, "alice", "alice-password-1")
	bobCookie := signupUser(t, base, "bob", "bob-password-1")
	alice := map[string]string{"Cookie": aliceCookie}
	bob := map[string]string{"Cookie": bobCookie}

	const outlineID = "public-share-doc"
	const nodeID = "node-shared-1"
	if res := putUpdate(t, base, outlineID, "dev_a", 1, []byte("one"), alice); res.Status != 200 {
		t.Fatalf("create outline: %d %s", res.Status, res.Body)
	}
	payload := []byte(`{"version":1,"outlineTitle":"Shared","root":{"id":"node-shared-1","text":"Root","progress":null,"horizon":null},"rows":[]}`)
	shareURL := base + "/api/outlines/" + outlineID + "/public-shares/" + nodeID

	// Only owners can manage public links; non-members are hidden and anonymous is 401.
	if res := doReq(t, http.MethodPut, shareURL, payload, nil); res.Status != http.StatusUnauthorized {
		t.Fatalf("anonymous put: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodPut, shareURL, payload, bob); res.Status != http.StatusNotFound {
		t.Fatalf("non-member put: %d %s", res.Status, res.Body)
	}
	if res := doJSON(t, http.MethodPost, base+"/api/outlines/"+outlineID+"/members",
		map[string]any{"username": "bob", "role": "editor"}, alice); res.Status != http.StatusCreated {
		t.Fatalf("add bob editor: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodPut, shareURL, payload, bob); res.Status != http.StatusForbidden {
		t.Fatalf("editor put: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodGet, base+"/api/outlines/"+outlineID+"/public-shares", nil, bob); res.Status != http.StatusForbidden {
		t.Fatalf("editor list shares: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodPut, base+"/api/outlines/"+outlineID+"/public-shares/bad%20id", payload, alice); res.Status != http.StatusBadRequest {
		t.Fatalf("invalid node id: %d %s", res.Status, res.Body)
	}

	res := doReq(t, http.MethodPut, shareURL, payload, alice)
	if res.Status != http.StatusOK {
		t.Fatalf("owner put share: %d %s", res.Status, res.Body)
	}
	share := decodeMap(t, res)["share"].(map[string]any)
	token := strField(t, share, "token")
	if strField(t, share, "nodeId") != nodeID || token == "" {
		t.Fatalf("share response: %v", share)
	}

	// Public read needs no cookie and returns exactly the subtree snapshot payload.
	publicURL := base + "/api/public/shares/" + token
	res = doReq(t, http.MethodGet, publicURL, nil, nil)
	if res.Status != http.StatusOK || string(res.Body) != string(payload) {
		t.Fatalf("public get: %d %s", res.Status, res.Body)
	}
	if res.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("public cache header: %q", res.Header.Get("Cache-Control"))
	}
	if res := doReq(t, http.MethodGet, base+"/api/public/shares/not-a-token", nil, nil); res.Status != http.StatusNotFound {
		t.Fatalf("invalid public token: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodGet, base+"/api/public/shares/abcdefghijklmnop", nil, nil); res.Status != http.StatusNotFound {
		t.Fatalf("unknown public token: %d %s", res.Status, res.Body)
	}

	res = doReq(t, http.MethodGet, base+"/api/outlines/"+outlineID+"/public-shares", nil, alice)
	shares := decodeSlice(t, decodeMap(t, res), "shares")
	if len(shares) != 1 || strField(t, shares[0].(map[string]any), "token") != token {
		t.Fatalf("owner list shares: %v", shares)
	}
	firstSHA := shaHex(payload)
	if referenced, err := store.BlobReferencedByAny(t.Context(), app.Store.Pool, firstSHA); err != nil || !referenced {
		t.Fatalf("public share blob should be referenced: ref=%v err=%v", referenced, err)
	}

	// Updating the same node keeps the token and removes the old unreferenced blob.
	updated := []byte(`{"version":1,"outlineTitle":"Shared","root":{"id":"node-shared-1","text":"Root updated","progress":"doing","horizon":null},"rows":[]}`)
	res = doReq(t, http.MethodPut, shareURL, updated, alice)
	if res.Status != http.StatusOK {
		t.Fatalf("update share: %d %s", res.Status, res.Body)
	}
	if strField(t, decodeMap(t, res)["share"].(map[string]any), "token") != token {
		t.Fatalf("token should stay stable on update: %s", res.Body)
	}
	res = doReq(t, http.MethodGet, publicURL, nil, nil)
	if res.Status != http.StatusOK || string(res.Body) != string(updated) {
		t.Fatalf("public get updated: %d %s", res.Status, res.Body)
	}
	if _, err := os.Stat(mustBlobPath(t, app, firstSHA)); !os.IsNotExist(err) {
		t.Fatalf("old share blob should be removed after update: %v", err)
	}

	// Revocation makes the public URL 404 and removes the blob.
	if res := doReq(t, http.MethodDelete, shareURL, nil, alice); res.Status != http.StatusNoContent {
		t.Fatalf("revoke share: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodDelete, shareURL, nil, alice); res.Status != http.StatusNotFound {
		t.Fatalf("revoke missing share: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodGet, publicURL, nil, nil); res.Status != http.StatusNotFound {
		t.Fatalf("public get after revoke: %d %s", res.Status, res.Body)
	}
	if _, err := os.Stat(mustBlobPath(t, app, shaHex(updated))); !os.IsNotExist(err) {
		t.Fatalf("revoked share blob should be removed: %v", err)
	}
	res = doReq(t, http.MethodGet, base+"/api/outlines/"+outlineID+"/public-shares", nil, alice)
	if len(decodeSlice(t, decodeMap(t, res), "shares")) != 0 {
		t.Fatalf("shares after revoke: %s", res.Body)
	}

	// A tombstoned outline hides any remaining public link.
	res = doReq(t, http.MethodPut, shareURL, payload, alice)
	if res.Status != http.StatusOK {
		t.Fatalf("recreate share: %d %s", res.Status, res.Body)
	}
	token = strField(t, decodeMap(t, res)["share"].(map[string]any), "token")
	publicURL = base + "/api/public/shares/" + token
	if res := doReq(t, http.MethodDelete, base+"/api/outlines/"+outlineID, nil, alice); res.Status != http.StatusOK {
		t.Fatalf("delete outline: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodGet, publicURL, nil, nil); res.Status != http.StatusNotFound {
		t.Fatalf("public get after outline delete: %d %s", res.Status, res.Body)
	}
}

func TestIntegrationPublicShareQuota(t *testing.T) {
	_, ts := setupIntegration(t, func(cfg *config.Config) {
		cfg.QuotaBytes = 10
	})
	base := ts.URL
	resetState(t, base)
	aliceCookie := signupUser(t, base, "alice", "alice-password-1")
	alice := map[string]string{"Cookie": aliceCookie}
	if res := putUpdate(t, base, "quota-share", "dev_a", 1, []byte("12345"), alice); res.Status != http.StatusOK {
		t.Fatalf("outline update: %d %s", res.Status, res.Body)
	}
	shareURL := base + "/api/outlines/quota-share/public-shares/node-1"
	if res := doReq(t, http.MethodPut, shareURL, []byte("123456"), alice); res.Status != http.StatusRequestEntityTooLarge {
		t.Fatalf("share over quota: %d %s", res.Status, res.Body)
	}
	if res := doReq(t, http.MethodPut, shareURL, []byte("12345"), alice); res.Status != http.StatusOK {
		t.Fatalf("share within quota: %d %s", res.Status, res.Body)
	}
	// Replacing a share counts the new size, not old + new.
	if res := doReq(t, http.MethodPut, shareURL, []byte("abcde"), alice); res.Status != http.StatusOK {
		t.Fatalf("share replacement at quota: %d %s", res.Status, res.Body)
	}
}
