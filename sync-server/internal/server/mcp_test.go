package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func mcpHostTicket(t *testing.T, base, cookie string) string {
	t.Helper()
	res := doReq(t, http.MethodPost, base+"/api/mcp/host-ticket", nil, map[string]string{"Cookie": cookie})
	if res.Status != http.StatusOK {
		t.Fatalf("host ticket: %d %s", res.Status, res.Body)
	}
	ticket := strField(t, decodeMap(t, res), "ticket")
	if ticket == "" {
		t.Fatalf("empty host ticket: %s", res.Body)
	}
	return ticket
}

func dialMcpHost(t *testing.T, base, ticket string) *websocket.Conn {
	t.Helper()
	wsBase := strings.Replace(strings.Replace(base, "http://", "ws://", 1), "https://", "wss://", 1)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, wsBase+"/api/mcp/host?ticket="+url.QueryEscape(ticket), nil)
	if err != nil {
		t.Fatalf("dial mcp host: %v", err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	return conn
}

func serveFakeMcpHost(t *testing.T, conn *websocket.Conn, calls chan<- string) {
	t.Helper()
	go func() {
		ctx := context.Background()
		for {
			_, data, err := conn.Read(ctx)
			if err != nil {
				return
			}
			var msg map[string]any
			if err := json.Unmarshal(data, &msg); err != nil {
				continue
			}
			switch msg["type"] {
			case "rpc":
				id, _ := msg["id"].(string)
				rawMessage, _ := json.Marshal(msg["message"])
				var rpc map[string]any
				_ = json.Unmarshal(rawMessage, &rpc)
				method, _ := rpc["method"].(string)
				if calls != nil {
					select {
					case calls <- method:
					default:
					}
				}
				if _, hasID := rpc["id"]; !hasID {
					writeFakeMcpResult(t, conn, id, 202, "")
					continue
				}
				var result any
				switch method {
				case "initialize":
					result = map[string]any{
						"protocolVersion": "2025-06-18",
						"capabilities":    map[string]any{"tools": map[string]any{}},
						"serverInfo":      map[string]any{"name": "au-outline-mcp", "version": "0.4.1"},
					}
				case "tools/list":
					result = map[string]any{"tools": []any{map[string]any{"name": "list_outlines"}}}
				case "tools/call":
					result = map[string]any{"content": []any{map[string]any{"type": "text", "text": "{\"outlines\":[]}"}}}
				default:
					result = map[string]any{}
				}
				body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": rpc["id"], "result": result})
				writeFakeMcpResult(t, conn, id, 200, string(body))
			}
		}
	}()
}

func writeFakeMcpResult(t *testing.T, conn *websocket.Conn, id string, status int, body string) {
	t.Helper()
	data, _ := json.Marshal(map[string]any{"type": "rpc_result", "id": id, "status": status, "body": body})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Write(ctx, websocket.MessageText, data); err != nil {
		t.Fatalf("write fake mcp result: %v", err)
	}
}

func TestIntegrationMcpTokens(t *testing.T) {
	app, ts := setupIntegration(t, nil)
	base := ts.URL
	resetState(t, base)
	cookie := mustLogin(t, base, "tester", "test-password", nil)
	authed := map[string]string{"Cookie": cookie}

	res := doReq(t, http.MethodGet, base+"/api/mcp/tokens", nil, authed)
	if res.Status != 200 || !strings.Contains(string(res.Body), `"tokens":[]`) {
		t.Fatalf("empty mcp tokens: %d %s", res.Status, res.Body)
	}
	res = doJSON(t, http.MethodPost, base+"/api/mcp/tokens", map[string]any{"name": "  Claude  "}, authed)
	if res.Status != http.StatusCreated {
		t.Fatalf("create mcp token: %d %s", res.Status, res.Body)
	}
	body := decodeMap(t, res)
	value := strField(t, body, "value")
	token := body["token"].(map[string]any)
	tokenID := strField(t, token, "id")
	if !strings.HasPrefix(value, "aum_") || strField(t, token, "name") != "Claude" {
		t.Fatalf("unexpected mcp token response: %v", body)
	}
	if stored := authHash(t, app, tokenID); stored == value || len(stored) != 64 {
		t.Fatalf("mcp token must be stored hashed: %q", stored)
	}
	// Device tokens can also manage MCP tokens.
	dev := doJSON(t, http.MethodPost, base+"/api/devices", map[string]any{"name": "Desktop"}, authed)
	deviceToken := strField(t, decodeMap(t, dev), "token")
	res = doReq(t, http.MethodGet, base+"/api/mcp/tokens", nil, map[string]string{"Authorization": "Bearer " + deviceToken})
	if res.Status != 200 || len(decodeSlice(t, decodeMap(t, res), "tokens")) != 1 {
		t.Fatalf("device token list mcp tokens: %d %s", res.Status, res.Body)
	}
	// Default name.
	res = doJSON(t, http.MethodPost, base+"/api/mcp/tokens", map[string]any{}, authed)
	if res.Status != http.StatusCreated || decodeMap(t, res)["token"].(map[string]any)["name"] != "MCP client" {
		t.Fatalf("default mcp token name: %d %s", res.Status, res.Body)
	}
	// MCP tokens are scoped to the MCP endpoint, not account APIs.
	res = doReq(t, http.MethodGet, base+"/api/devices", nil, map[string]string{"Authorization": "Bearer " + value})
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("mcp token should not authenticate devices: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodDelete, base+"/api/mcp/tokens/"+tokenID, nil, authed)
	if res.Status != 200 || decodeMap(t, res)["revoked"] != true {
		t.Fatalf("revoke mcp token: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodDelete, base+"/api/mcp/tokens/"+tokenID, nil, authed)
	if res.Status != http.StatusNotFound {
		t.Fatalf("double revoke mcp token: %d %s", res.Status, res.Body)
	}
	// Revoked token is rejected on the MCP endpoint before host lookup.
	initReq := map[string]any{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": map[string]any{}}
	res = doJSON(t, http.MethodPost, base+"/api/mcp", initReq, map[string]string{"Authorization": "Bearer " + value})
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("revoked mcp token should fail: %d %s", res.Status, res.Body)
	}
}

func authHash(t *testing.T, app *App, tokenID string) string {
	t.Helper()
	var hash string
	if err := app.Store.Pool.QueryRow(context.Background(), "SELECT token_hash FROM mcp_tokens WHERE id = $1", tokenID).Scan(&hash); err != nil {
		t.Fatal(err)
	}
	return hash
}

func TestIntegrationMcpOnlineRelay(t *testing.T) {
	_, ts := setupIntegration(t, nil)
	base := ts.URL
	resetState(t, base)
	cookie := mustLogin(t, base, "tester", "test-password", nil)
	authed := map[string]string{"Cookie": cookie}
	tokenRes := doJSON(t, http.MethodPost, base+"/api/mcp/tokens", map[string]any{"name": "Agent"}, authed)
	if tokenRes.Status != http.StatusCreated {
		t.Fatalf("create mcp token: %d %s", tokenRes.Status, tokenRes.Body)
	}
	mcpToken := strField(t, decodeMap(t, tokenRes), "value")
	bearer := map[string]string{"Authorization": "Bearer " + mcpToken, "Content-Type": "application/json"}

	if res := doReq(t, http.MethodPost, base+"/api/mcp/host-ticket", nil, nil); res.Status != http.StatusUnauthorized {
		t.Fatalf("unauthenticated host ticket: %d %s", res.Status, res.Body)
	}
	initBody := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}`
	res := doReq(t, http.MethodPost, base+"/api/mcp", []byte(initBody), bearer)
	if res.Status != http.StatusServiceUnavailable {
		t.Fatalf("initialize without app: %d %s", res.Status, res.Body)
	}

	ticket := mcpHostTicket(t, base, cookie)
	conn := dialMcpHost(t, base, ticket)
	calls := make(chan string, 16)
	serveFakeMcpHost(t, conn, calls)
	// Invalid/reused ticket.
	wsBase := strings.Replace(base, "http://", "ws://", 1)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, resp, err := websocket.Dial(ctx, wsBase+"/api/mcp/host?ticket="+url.QueryEscape(ticket), nil); err == nil || resp == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("reused host ticket should be rejected: %v", err)
	}

	res = doReq(t, http.MethodPost, base+"/api/mcp", []byte(initBody), bearer)
	if res.Status != http.StatusOK {
		t.Fatalf("initialize: %d %s", res.Status, res.Body)
	}
	session := res.Header.Get("Mcp-Session-Id")
	if session == "" || !strings.Contains(string(res.Body), `"au-outline-mcp"`) {
		t.Fatalf("initialize response missing session/serverInfo: headers=%v body=%s", res.Header, res.Body)
	}
	if method := <-calls; method != "initialize" {
		t.Fatalf("expected initialize RPC, got %q", method)
	}

	notify := `{"jsonrpc":"2.0","method":"notifications/initialized"}`
	res = doReq(t, http.MethodPost, base+"/api/mcp", []byte(notify), withHeaders(bearer, "Mcp-Session-Id", session))
	if res.Status != http.StatusAccepted || len(res.Body) != 0 {
		t.Fatalf("notification: %d %s", res.Status, res.Body)
	}

	listBody := `{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}`
	res = doReq(t, http.MethodPost, base+"/api/mcp", []byte(listBody), withHeaders(bearer, "Mcp-Session-Id", session))
	if res.Status != http.StatusOK || !strings.Contains(string(res.Body), `"list_outlines"`) {
		t.Fatalf("tools/list: %d %s", res.Status, res.Body)
	}

	// Missing or unknown session.
	res = doReq(t, http.MethodPost, base+"/api/mcp", []byte(listBody), bearer)
	if res.Status != http.StatusBadRequest {
		t.Fatalf("missing session header: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodPost, base+"/api/mcp", []byte(listBody), withHeaders(bearer, "Mcp-Session-Id", "ms_missing"))
	if res.Status != http.StatusNotFound {
		t.Fatalf("unknown session: %d %s", res.Status, res.Body)
	}
	// Auth errors and unsupported methods.
	res = doReq(t, http.MethodPost, base+"/api/mcp", []byte(initBody), map[string]string{"Content-Type": "application/json"})
	if res.Status != http.StatusUnauthorized {
		t.Fatalf("unauthenticated mcp: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodGet, base+"/api/mcp", nil, bearer)
	if res.Status != http.StatusMethodNotAllowed {
		t.Fatalf("GET mcp should be 405: %d %s", res.Status, res.Body)
	}
	// Another user cannot use this session.
	cookieBob := signupUser(t, base, "bob", "bob-password-1")
	bobTokenRes := doJSON(t, http.MethodPost, base+"/api/mcp/tokens", map[string]any{"name": "Bob"}, map[string]string{"Cookie": cookieBob})
	bobBearer := map[string]string{"Authorization": "Bearer " + strField(t, decodeMap(t, bobTokenRes), "value"), "Content-Type": "application/json"}
	res = doReq(t, http.MethodPost, base+"/api/mcp", []byte(listBody), withHeaders(bobBearer, "Mcp-Session-Id", session))
	if res.Status != http.StatusNotFound {
		t.Fatalf("cross-user session should be 404: %d %s", res.Status, res.Body)
	}

	res = doReq(t, http.MethodDelete, base+"/api/mcp", nil, withHeaders(bearer, "Mcp-Session-Id", session))
	if res.Status != http.StatusNoContent {
		t.Fatalf("delete session: %d %s", res.Status, res.Body)
	}
	res = doReq(t, http.MethodPost, base+"/api/mcp", []byte(listBody), withHeaders(bearer, "Mcp-Session-Id", session))
	if res.Status != http.StatusNotFound {
		t.Fatalf("session after delete: %d %s", res.Status, res.Body)
	}
	// Host disconnect fails new sessions.
	_ = conn.Close(websocket.StatusNormalClosure, "bye")
	time.Sleep(50 * time.Millisecond)
	res = doReq(t, http.MethodPost, base+"/api/mcp", []byte(initBody), bearer)
	if res.Status != http.StatusServiceUnavailable {
		t.Fatalf("initialize after host disconnect: %d %s", res.Status, res.Body)
	}
}
