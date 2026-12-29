package server

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestRedirectURIMatching(t *testing.T) {
	cases := []struct {
		registered, requested string
		want                  bool
	}{
		{"http://localhost/oauth/callback", "http://localhost:7777/oauth/callback", true},
		{"http://127.0.0.1/cb", "http://127.0.0.1:1234/cb", true},
		{"http://localhost/cb", "http://localhost:7777/other", false},
		{"http://localhost/cb", "http://127.0.0.1:7777/cb", false},
		{"https://app.example/cb", "https://app.example:8443/cb", false},
		{"https://app.example/cb", "https://app.example/cb", true},
		{"cursor://anysphere.cursor-mcp/oauth/callback", "cursor://anysphere.cursor-mcp/oauth/callback", true},
	}
	for _, c := range cases {
		if got := redirectURIMatches(c.registered, c.requested); got != c.want {
			t.Errorf("redirectURIMatches(%q, %q) = %v, want %v", c.registered, c.requested, got, c.want)
		}
	}
	for _, bad := range []string{"", "http://example.com/cb", "javascript:alert(1)", "https://a/cb#frag", "/relative"} {
		if validateRedirectURI(bad) == nil {
			t.Errorf("validateRedirectURI(%q) accepted", bad)
		}
	}
}

func TestAuthorizePageSendsOriginOnSubmit(t *testing.T) {
	rec := httptest.NewRecorder()
	writeAuthorizeHTML(rec, http.StatusOK, authorizeTemplate, authorizePage{})
	if !strings.Contains(rec.Body.String(), `<meta name="referrer" content="same-origin">`) {
		t.Fatal("consent page must override no-referrer so the form POST carries an Origin")
	}
}

func noRedirectClient() *http.Client {
	return &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func postForm(t *testing.T, base, path string, form url.Values, headers map[string]string) httpResult {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, base+path, strings.NewReader(form.Encode()))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := noRedirectClient().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return httpResult{Status: resp.StatusCode, Header: resp.Header, Body: data}
}

const testVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"

func TestIntegrationOAuthAuthorizationCodeFlow(t *testing.T) {
	_, ts := setupIntegration(t, nil)
	base := ts.URL
	resetState(t, base)
	cookie := signupUser(t, base, "alice", "password1234")
	auth := map[string]string{"Cookie": cookie}

	// Unauthenticated MCP requests advertise the protected resource metadata.
	res := doReq(t, http.MethodPost, base+"/api/mcp", []byte(`{}`), map[string]string{"Origin": testOrigin})
	if res.Status != http.StatusUnauthorized || !strings.Contains(res.Header.Get("WWW-Authenticate"), "/.well-known/oauth-protected-resource/api/mcp") {
		t.Fatalf("401 challenge: %d %v", res.Status, res.Header)
	}
	res = doReq(t, http.MethodGet, base+"/.well-known/oauth-protected-resource/api/mcp", nil, nil)
	meta := decodeMap(t, res)
	if strField(t, meta, "resource") != testOrigin+"/api/mcp" {
		t.Fatalf("resource metadata: %s", res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/.well-known/oauth-authorization-server", nil, nil)
	meta = decodeMap(t, res)
	if strField(t, meta, "token_endpoint") != testOrigin+"/api/oauth/token" {
		t.Fatalf("AS metadata: %s", res.Body)
	}

	// Create a per-account client.
	res = doJSON(t, http.MethodPost, base+"/api/mcp/oauth-clients", map[string]any{"name": "Gemini CLI"}, auth)
	if res.Status != http.StatusCreated {
		t.Fatalf("create client: %d %s", res.Status, res.Body)
	}
	created := decodeMap(t, res)
	secret := strField(t, created, "secret")
	clientID := strField(t, created["client"].(map[string]any), "id")

	challenge := pkceChallenge(testVerifier)
	authorize := url.Values{
		"response_type": {"code"}, "client_id": {clientID}, "redirect_uri": {"http://localhost:7777/oauth/callback"},
		"state": {"xyz"}, "code_challenge": {challenge}, "code_challenge_method": {"S256"},
	}
	res = doReq(t, http.MethodGet, base+"/api/oauth/authorize?"+authorize.Encode(), nil, auth)
	if res.Status != http.StatusOK || !strings.Contains(string(res.Body), "Signed in as") {
		t.Fatalf("consent page: %d %s", res.Status, res.Body)
	}
	// Unregistered redirect never redirects.
	bad := url.Values{}
	for k, v := range authorize {
		bad[k] = v
	}
	bad.Set("redirect_uri", "https://evil.example/cb")
	res = doReq(t, http.MethodGet, base+"/api/oauth/authorize?"+bad.Encode(), nil, auth)
	if res.Status != http.StatusBadRequest || res.Header.Get("Location") != "" {
		t.Fatalf("bad redirect: %d", res.Status)
	}

	// Wrong password does not issue a code.
	form := url.Values{}
	for k, v := range authorize {
		form[k] = v
	}
	form.Set("decision", "approve")
	form.Set("username", "alice")
	form.Set("password", "wrong-password")
	res = postForm(t, base, "/api/oauth/authorize", form, map[string]string{"Origin": testOrigin})
	if res.Status != http.StatusUnauthorized || res.Header.Get("Location") != "" {
		t.Fatalf("bad login: %d", res.Status)
	}

	// Approve with credentials.
	form.Set("password", "password1234")
	res = postForm(t, base, "/api/oauth/authorize", form, map[string]string{"Origin": testOrigin})
	if res.Status != http.StatusSeeOther {
		t.Fatalf("approve: %d %s", res.Status, res.Body)
	}
	loc, err := url.Parse(res.Header.Get("Location"))
	if err != nil || loc.Query().Get("state") != "xyz" || loc.Query().Get("code") == "" || loc.Host != "localhost:7777" {
		t.Fatalf("redirect: %v", res.Header.Get("Location"))
	}
	code := loc.Query().Get("code")

	token := func(extra url.Values, headers map[string]string) httpResult {
		f := url.Values{"client_id": {clientID}}
		for k, v := range extra {
			f[k] = v
		}
		return postForm(t, base, "/api/oauth/token", f, headers)
	}
	exchange := url.Values{
		"grant_type": {"authorization_code"}, "code": {code}, "code_verifier": {testVerifier},
		"redirect_uri": {"http://localhost:7777/oauth/callback"},
	}
	if res := token(exchange, nil); res.Status != http.StatusUnauthorized {
		t.Fatalf("missing secret: %d %s", res.Status, res.Body)
	}
	wrongVerifier := url.Values{"client_secret": {secret}}
	for k, v := range exchange {
		wrongVerifier[k] = v
	}
	wrongVerifier.Set("code_verifier", strings.Repeat("a", 43))
	if res := token(wrongVerifier, nil); res.Status != http.StatusBadRequest {
		t.Fatalf("wrong verifier: %d %s", res.Status, res.Body)
	}
	// The failed attempt consumed the code (single use).
	exchange.Set("client_secret", secret)
	if res := token(exchange, nil); res.Status != http.StatusBadRequest {
		t.Fatalf("code reuse: %d %s", res.Status, res.Body)
	}

	// Fresh code, successful exchange.
	res = postForm(t, base, "/api/oauth/authorize", form, map[string]string{"Origin": testOrigin})
	loc, _ = url.Parse(res.Header.Get("Location"))
	exchange.Set("code", loc.Query().Get("code"))
	res = token(exchange, nil)
	if res.Status != http.StatusOK {
		t.Fatalf("exchange: %d %s", res.Status, res.Body)
	}
	tokens := decodeMap(t, res)
	access := strField(t, tokens, "access_token")
	refresh := strField(t, tokens, "refresh_token")

	res = doJSON(t, http.MethodPost, base+"/api/mcp", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": map[string]any{}},
		map[string]string{"Authorization": "Bearer " + access})
	if res.Status == http.StatusUnauthorized {
		t.Fatalf("access token rejected: %s", res.Body)
	}
	// OAuth tokens are not valid on other endpoints.
	if res := doReq(t, http.MethodGet, base+"/api/outlines", nil, map[string]string{"Authorization": "Bearer " + access}); res.Status != http.StatusUnauthorized {
		t.Fatalf("access token on /api/outlines: %d", res.Status)
	}

	// Refresh rotates; replaying the old refresh token revokes the grant.
	rotated := token(url.Values{"grant_type": {"refresh_token"}, "refresh_token": {refresh}, "client_secret": {secret}}, nil)
	if rotated.Status != http.StatusOK {
		t.Fatalf("refresh: %d %s", rotated.Status, rotated.Body)
	}
	newRefresh := strField(t, decodeMap(t, rotated), "refresh_token")
	if res := token(url.Values{"grant_type": {"refresh_token"}, "refresh_token": {refresh}, "client_secret": {secret}}, nil); res.Status != http.StatusBadRequest {
		t.Fatalf("refresh replay: %d", res.Status)
	}
	if res := token(url.Values{"grant_type": {"refresh_token"}, "refresh_token": {newRefresh}, "client_secret": {secret}}, nil); res.Status != http.StatusBadRequest {
		t.Fatalf("refresh after replay should be revoked: %d", res.Status)
	}
	res = doJSON(t, http.MethodPost, base+"/api/mcp", map[string]any{"jsonrpc": "2.0", "id": 2, "method": "ping"},
		map[string]string{"Authorization": "Bearer " + access})
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("access token after revocation: %d", res.Status)
	}

	// Another account cannot use alice's client.
	bobCookie := signupUser(t, base, "bob", "password1234")
	_ = bobCookie
	form.Set("username", "bob")
	form.Set("password", "password1234")
	res = postForm(t, base, "/api/oauth/authorize", form, map[string]string{"Origin": testOrigin})
	if res.Status != http.StatusForbidden {
		t.Fatalf("foreign client: %d", res.Status)
	}

	// Revoking the client invalidates it.
	res = doJSON(t, http.MethodDelete, base+"/api/mcp/oauth-clients/"+clientID, nil, auth)
	if res.Status != http.StatusOK {
		t.Fatalf("revoke client: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/oauth/authorize?"+authorize.Encode(), nil, auth)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("revoked client authorize: %d", res.Status)
	}
}

func TestIntegrationOAuthHostedRedirectURI(t *testing.T) {
	_, ts := setupIntegration(t, nil)
	base := ts.URL
	resetState(t, base)
	headers := map[string]string{"Cookie": signupUser(t, base, "alice", "password1234")}
	const redirect = "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-example"

	res := doJSON(t, http.MethodPost, base+"/api/mcp/oauth-clients",
		map[string]any{"name": "Gemini", "redirectUris": []string{redirect}}, headers)
	if res.Status != http.StatusCreated {
		t.Fatalf("create client: %d %s", res.Status, res.Body)
	}
	query := url.Values{
		"response_type": {"code"}, "client_id": {strField(t, decodeMap(t, res)["client"].(map[string]any), "id")},
		"redirect_uri": {redirect}, "code_challenge": {pkceChallenge(testVerifier)}, "code_challenge_method": {"S256"},
	}
	res = doReq(t, http.MethodGet, base+"/api/oauth/authorize?"+query.Encode(), nil, headers)
	if res.Status != http.StatusOK {
		t.Fatalf("consent page: %d %s", res.Status, res.Body)
	}
}

func TestIntegrationOAuthDynamicRegistration(t *testing.T) {
	_, ts := setupIntegration(t, nil)
	base := ts.URL
	resetState(t, base)
	signupUser(t, base, "alice", "password1234")

	res := doJSON(t, http.MethodPost, base+"/api/oauth/register", map[string]any{
		"client_name": "Some Agent", "redirect_uris": []string{"http://127.0.0.1/callback"},
	}, nil)
	if res.Status != http.StatusCreated {
		t.Fatalf("register: %d %s", res.Status, res.Body)
	}
	reg := decodeMap(t, res)
	if _, hasSecret := reg["client_secret"]; hasSecret || !strings.HasPrefix(strField(t, reg, "client_id"), "aoc_") {
		t.Fatalf("public client registration: %s", res.Body)
	}
	res = doJSON(t, http.MethodPost, base+"/api/oauth/register", map[string]any{
		"redirect_uris": []string{"http://example.com/callback"},
	}, nil)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("insecure redirect accepted: %d", res.Status)
	}
}
