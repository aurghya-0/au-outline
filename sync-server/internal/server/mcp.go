package server

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"au-outline-sync/internal/auth"

	"github.com/coder/websocket"
	"github.com/jackc/pgx/v5"
)

const (
	mcpTicketTTL          = 30 * time.Second
	mcpCallTimeout        = 45 * time.Second
	mcpMaxRequestBytes    = 16 * 1024 * 1024
	mcpMaxWSMessageBytes  = 32 * 1024 * 1024
	mcpHostSendBuffer     = 128
	mcpMaxSessionIDLength = 128
)

type mcpTokenJSON struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	CreatedAt  int64  `json:"createdAt"`
	LastUsedAt *int64 `json:"lastUsedAt"`
	RevokedAt  *int64 `json:"revokedAt"`
}

type mcpTicket struct {
	UserID    string
	Username  string
	ExpiresAt int64
}

type mcpHost struct {
	id          string
	userID      string
	username    string
	conn        *websocket.Conn
	send        chan []byte
	cancel      context.CancelFunc
	connectedAt int64
	appVersion  string
}

func (h *mcpHost) trySend(data []byte) bool {
	select {
	case h.send <- data:
		return true
	default:
		return false
	}
}

type mcpPending struct {
	hostID string
	ch     chan mcpRPCResult
}

type mcpRPCResult struct {
	Status int
	Body   []byte
}

type mcpHub struct {
	mu       sync.Mutex
	tickets  map[string]mcpTicket
	hosts    map[string]*mcpHost
	sessions map[string]string
	pending  map[string]mcpPending
}

func newMcpHub() *mcpHub {
	return &mcpHub{
		tickets:  make(map[string]mcpTicket),
		hosts:    make(map[string]*mcpHost),
		sessions: make(map[string]string),
		pending:  make(map[string]mcpPending),
	}
}

func (h *mcpHub) issueTicket(token string, ticket mcpTicket) {
	now := time.Now().UnixMilli()
	h.mu.Lock()
	defer h.mu.Unlock()
	for key, existing := range h.tickets {
		if existing.ExpiresAt <= now {
			delete(h.tickets, key)
		}
	}
	if len(h.tickets) > 10000 {
		for key := range h.tickets {
			delete(h.tickets, key)
			if len(h.tickets) <= 5000 {
				break
			}
		}
	}
	h.tickets[token] = ticket
}

func (h *mcpHub) consumeTicket(token string) (mcpTicket, bool) {
	if token == "" || len(token) > 256 {
		return mcpTicket{}, false
	}
	now := time.Now().UnixMilli()
	h.mu.Lock()
	defer h.mu.Unlock()
	ticket, ok := h.tickets[token]
	if !ok {
		return mcpTicket{}, false
	}
	delete(h.tickets, token)
	if ticket.ExpiresAt <= now {
		return mcpTicket{}, false
	}
	return ticket, true
}

func (h *mcpHub) addHost(host *mcpHost) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.hosts[host.id] = host
}

func (h *mcpHub) removeHost(host *mcpHost) {
	h.mu.Lock()
	if h.hosts[host.id] == host {
		delete(h.hosts, host.id)
	}
	for sessionID, hostID := range h.sessions {
		if hostID == host.id {
			delete(h.sessions, sessionID)
		}
	}
	failed := make([]chan mcpRPCResult, 0)
	for rpcID, call := range h.pending {
		if call.hostID == host.id {
			delete(h.pending, rpcID)
			failed = append(failed, call.ch)
		}
	}
	h.mu.Unlock()
	for _, ch := range failed {
		select {
		case ch <- mcpRPCResult{Status: http.StatusServiceUnavailable, Body: []byte(`{"error":"au-outline app disconnected"}`)}:
		default:
		}
	}
}

func (h *mcpHub) setHostAppVersion(host *mcpHost, version string) {
	h.mu.Lock()
	if h.hosts[host.id] == host {
		host.appVersion = version
	}
	h.mu.Unlock()
}

func (h *mcpHub) selectHostLocked(userID string) *mcpHost {
	var selected *mcpHost
	for _, host := range h.hosts {
		if host.userID != userID {
			continue
		}
		if selected == nil || host.connectedAt > selected.connectedAt || (host.connectedAt == selected.connectedAt && host.id > selected.id) {
			selected = host
		}
	}
	return selected
}

func (h *mcpHub) hostForSessionLocked(userID, sessionID string) *mcpHost {
	hostID, ok := h.sessions[sessionID]
	if !ok {
		return nil
	}
	host := h.hosts[hostID]
	if host == nil {
		delete(h.sessions, sessionID)
		return nil
	}
	if host.userID != userID {
		// Do not let another account invalidate someone else's session.
		return nil
	}
	return host
}

func (h *mcpHub) callOnHost(ctx context.Context, host *mcpHost, sessionID string, payload []byte) (mcpRPCResult, error) {
	rpcID, err := auth.RandomID("mr_", 12)
	if err != nil {
		return mcpRPCResult{}, httpErr(http.StatusInternalServerError, "internal error")
	}
	ch := make(chan mcpRPCResult, 1)
	h.mu.Lock()
	if h.hosts[host.id] != host {
		h.mu.Unlock()
		return mcpRPCResult{}, httpErr(http.StatusServiceUnavailable, "au-outline app is offline")
	}
	h.pending[rpcID] = mcpPending{hostID: host.id, ch: ch}
	h.mu.Unlock()
	removePending := func() {
		h.mu.Lock()
		delete(h.pending, rpcID)
		h.mu.Unlock()
	}
	message, err := json.Marshal(map[string]any{
		"type":      "rpc",
		"id":        rpcID,
		"sessionId": sessionID,
		"message":   json.RawMessage(payload),
	})
	if err != nil {
		removePending()
		return mcpRPCResult{}, err
	}
	if !host.trySend(message) {
		removePending()
		return mcpRPCResult{}, httpErr(http.StatusServiceUnavailable, "au-outline app is busy")
	}
	timer := time.NewTimer(mcpCallTimeout)
	defer timer.Stop()
	select {
	case result := <-ch:
		return result, nil
	case <-ctx.Done():
		removePending()
		return mcpRPCResult{}, httpErr(http.StatusGatewayTimeout, "request cancelled")
	case <-timer.C:
		removePending()
		return mcpRPCResult{}, httpErr(http.StatusGatewayTimeout, "au-outline app did not answer")
	}
}

func (h *mcpHub) callSession(ctx context.Context, userID, sessionID string, payload []byte) (mcpRPCResult, error) {
	h.mu.Lock()
	host := h.hostForSessionLocked(userID, sessionID)
	h.mu.Unlock()
	if host == nil {
		return mcpRPCResult{}, httpErr(http.StatusNotFound, "MCP session not found")
	}
	return h.callOnHost(ctx, host, sessionID, payload)
}

func (h *mcpHub) newSession(ctx context.Context, userID string, payload []byte) (string, mcpRPCResult, error) {
	h.mu.Lock()
	host := h.selectHostLocked(userID)
	h.mu.Unlock()
	if host == nil {
		return "", mcpRPCResult{}, httpErr(http.StatusServiceUnavailable, "no au-outline app is connected for this account")
	}
	sessionID, err := auth.RandomID("ms_", 16)
	if err != nil {
		return "", mcpRPCResult{}, err
	}
	h.mu.Lock()
	if h.hosts[host.id] != host {
		h.mu.Unlock()
		return "", mcpRPCResult{}, httpErr(http.StatusServiceUnavailable, "au-outline app is offline")
	}
	h.sessions[sessionID] = host.id
	h.mu.Unlock()
	result, err := h.callOnHost(ctx, host, sessionID, payload)
	if err != nil || result.Status < 200 || result.Status >= 300 {
		h.mu.Lock()
		if h.sessions[sessionID] == host.id {
			delete(h.sessions, sessionID)
		}
		h.mu.Unlock()
		return "", result, err
	}
	return sessionID, result, nil
}

func (h *mcpHub) closeSession(userID, sessionID string) {
	h.mu.Lock()
	host := h.hostForSessionLocked(userID, sessionID)
	delete(h.sessions, sessionID)
	h.mu.Unlock()
	if host == nil {
		return
	}
	message, err := json.Marshal(map[string]any{"type": "close_session", "sessionId": sessionID})
	if err != nil {
		return
	}
	_ = host.trySend(message)
}

func (h *mcpHub) deliver(hostID, rpcID string, result mcpRPCResult) {
	h.mu.Lock()
	call, ok := h.pending[rpcID]
	if ok && call.hostID == hostID {
		delete(h.pending, rpcID)
	} else {
		ok = false
	}
	h.mu.Unlock()
	if !ok {
		return
	}
	select {
	case call.ch <- result:
	default:
	}
}

func (h *mcpHub) reset() {
	h.mu.Lock()
	hosts := make([]*mcpHost, 0, len(h.hosts))
	for _, host := range h.hosts {
		hosts = append(hosts, host)
	}
	h.tickets = make(map[string]mcpTicket)
	h.hosts = make(map[string]*mcpHost)
	h.sessions = make(map[string]string)
	for rpcID, call := range h.pending {
		delete(h.pending, rpcID)
		select {
		case call.ch <- mcpRPCResult{Status: http.StatusServiceUnavailable, Body: []byte(`{"error":"server reset"}`)}:
		default:
		}
	}
	h.mu.Unlock()
	for _, host := range hosts {
		host.cancel()
	}
}

func (a *App) routeMcp(w http.ResponseWriter, r *http.Request, seg []string) error {
	switch {
	case len(seg) == 2:
		return a.handleMcpEndpoint(w, r)
	case len(seg) == 3 && seg[2] == "host-ticket":
		if err := methodNotAllowed(r, http.MethodPost); err != nil {
			return err
		}
		actx, err := a.requireAuth(r)
		if err != nil {
			return err
		}
		return a.handleMcpHostTicket(w, r, actx)
	case len(seg) == 3 && seg[2] == "host":
		return a.handleMcpHostSocket(w, r)
	case len(seg) == 3 && seg[2] == "tokens":
		actx, err := a.requireAuth(r)
		if err != nil {
			return err
		}
		switch r.Method {
		case http.MethodGet:
			return a.handleListMcpTokens(w, r, actx)
		case http.MethodPost:
			return a.handleCreateMcpToken(w, r, actx)
		default:
			return httpErr(http.StatusMethodNotAllowed, "method not allowed")
		}
	case len(seg) == 3 && seg[2] == "oauth-clients":
		actx, err := a.requireAuth(r)
		if err != nil {
			return err
		}
		switch r.Method {
		case http.MethodGet:
			return a.handleListOAuthClients(w, r, actx)
		case http.MethodPost:
			return a.handleCreateOAuthClient(w, r, actx)
		default:
			return httpErr(http.StatusMethodNotAllowed, "method not allowed")
		}
	case len(seg) == 4 && seg[2] == "oauth-clients":
		if err := methodNotAllowed(r, http.MethodDelete); err != nil {
			return err
		}
		actx, err := a.requireAuth(r)
		if err != nil {
			return err
		}
		return a.handleRevokeOAuthClient(w, r, actx, seg[3])
	case len(seg) == 4 && seg[2] == "tokens":
		if err := methodNotAllowed(r, http.MethodDelete); err != nil {
			return err
		}
		actx, err := a.requireAuth(r)
		if err != nil {
			return err
		}
		return a.handleRevokeMcpToken(w, r, actx, seg[3])
	default:
		return httpErr(http.StatusNotFound, "not found")
	}
}

func (a *App) authenticateMcp(r *http.Request) (*authContext, error) {
	token, present := auth.BearerToken(r)
	if present {
		if token == "" || len(token) > 512 {
			return nil, httpErr(http.StatusUnauthorized, "authentication required")
		}
		if strings.HasPrefix(token, auth.McpTokenPrefix) {
			ctx := r.Context()
			hash := auth.HashToken(token)
			var tokenID, userID, username, role string
			var createdAt int64
			nowMs := time.Now().UnixMilli()
			err := a.Store.Pool.QueryRow(ctx, `
				SELECT t.id, t.user_id, u.username, u.role, u.created_at
				FROM mcp_tokens t JOIN users u ON u.id = t.user_id
				WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND u.disabled_at IS NULL
				  AND (t.expires_at IS NULL OR t.expires_at > $2)`, hash, nowMs).
				Scan(&tokenID, &userID, &username, &role, &createdAt)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, httpErr(http.StatusUnauthorized, "authentication required")
			}
			if err != nil {
				return nil, err
			}
			_, _ = a.Store.Pool.Exec(ctx, "UPDATE mcp_tokens SET last_used_at = $1 WHERE id = $2", time.Now().UnixMilli(), tokenID)
			return &authContext{Kind: "mcp_token", UserID: userID, Username: username, Role: role, CreatedAt: createdAt}, nil
		}
	}
	return a.requireAuth(r)
}

func (a *App) handleMcpHostTicket(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	token, err := auth.RandomToken(32)
	if err != nil {
		return err
	}
	expiresAt := time.Now().Add(mcpTicketTTL).UnixMilli()
	a.mcp.issueTicket(token, mcpTicket{UserID: actx.UserID, Username: actx.Username, ExpiresAt: expiresAt})
	writeJSON(w, http.StatusOK, map[string]any{"ticket": token, "expiresAt": expiresAt})
	return nil
}

type mcpHostInbound struct {
	Type       string `json:"type"`
	ID         string `json:"id"`
	Status     int    `json:"status"`
	Body       string `json:"body"`
	AppVersion string `json:"appVersion"`
}

func (a *App) handleMcpHostSocket(w http.ResponseWriter, r *http.Request) error {
	if err := methodNotAllowed(r, http.MethodGet); err != nil {
		return err
	}
	if !liveOriginAllowed(r, allowedOrigin(r, a.Config)) {
		return httpErr(http.StatusForbidden, "origin not allowed")
	}
	ticket, ok := a.mcp.consumeTicket(r.URL.Query().Get("ticket"))
	if !ok {
		return httpErr(http.StatusUnauthorized, "invalid MCP host ticket")
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return nil
	}
	conn.SetReadLimit(mcpMaxWSMessageBytes)
	id, err := auth.RandomID("mh_", 8)
	if err != nil {
		_ = conn.Close(websocket.StatusInternalError, "server error")
		return nil
	}
	ctx, cancel := context.WithCancel(r.Context())
	host := &mcpHost{
		id:          id,
		userID:      ticket.UserID,
		username:    ticket.Username,
		conn:        conn,
		send:        make(chan []byte, mcpHostSendBuffer),
		cancel:      cancel,
		connectedAt: time.Now().UnixMilli(),
	}
	a.mcp.addHost(host)
	go a.mcp.writeLoop(ctx, host)
	defer func() {
		cancel()
		a.mcp.removeHost(host)
		_ = conn.CloseNow()
	}()
	welcome, err := json.Marshal(map[string]any{"type": "welcome", "hostId": host.id})
	if err == nil {
		host.trySend(welcome)
	}
	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			return nil
		}
		if typ != websocket.MessageText || len(data) > mcpMaxWSMessageBytes {
			continue
		}
		var msg mcpHostInbound
		if err := json.Unmarshal(data, &msg); err != nil {
			continue
		}
		switch msg.Type {
		case "hello":
			a.mcp.setHostAppVersion(host, msg.AppVersion)
		case "ping":
			pong, _ := json.Marshal(map[string]any{"type": "pong"})
			host.trySend(pong)
		case "rpc_result":
			status := msg.Status
			if status == 0 {
				status = http.StatusOK
			}
			a.mcp.deliver(host.id, msg.ID, mcpRPCResult{Status: status, Body: []byte(msg.Body)})
		}
	}
}

func (h *mcpHub) writeLoop(ctx context.Context, host *mcpHost) {
	for {
		select {
		case <-ctx.Done():
			return
		case data := <-host.send:
			writeCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := host.conn.Write(writeCtx, websocket.MessageText, data)
			cancel()
			if err != nil {
				host.cancel()
				return
			}
		}
	}
}

func (a *App) handleMcpEndpoint(w http.ResponseWriter, r *http.Request) error {
	actx, err := a.authenticateMcp(r)
	if err != nil {
		if status, _ := errorFrom(err); status == http.StatusUnauthorized {
			w.Header().Set("WWW-Authenticate", `Bearer resource_metadata="`+a.protectedResourceMetadataURL(r)+`"`)
		}
		return err
	}
	switch r.Method {
	case http.MethodPost:
		return a.handleMcpPost(w, r, actx)
	case http.MethodDelete:
		return a.handleMcpDelete(w, r, actx)
	case http.MethodGet:
		w.Header().Set("Allow", "POST, DELETE")
		return httpErr(http.StatusMethodNotAllowed, "SSE stream is not enabled; use POST")
	default:
		w.Header().Set("Allow", "POST, DELETE")
		return httpErr(http.StatusMethodNotAllowed, "method not allowed")
	}
}

func writeMcpResult(w http.ResponseWriter, result mcpRPCResult) {
	status := result.Status
	if status == 0 {
		status = http.StatusOK
	}
	if len(result.Body) == 0 {
		w.WriteHeader(status)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(result.Body)
}

func (a *App) handleMcpPost(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	if r.ContentLength > mcpMaxRequestBytes {
		return httpErr(http.StatusRequestEntityTooLarge, "MCP request is too large")
	}
	data, err := io.ReadAll(io.LimitReader(r.Body, mcpMaxRequestBytes+1))
	if err != nil {
		return httpErr(http.StatusBadRequest, "invalid request body")
	}
	if len(data) > mcpMaxRequestBytes {
		return httpErr(http.StatusRequestEntityTooLarge, "MCP request is too large")
	}
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return httpErr(http.StatusBadRequest, "MCP request must be a JSON-RPC object")
	}
	var envelope map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &envelope); err != nil {
		return httpErr(http.StatusBadRequest, "invalid JSON-RPC body")
	}
	methodRaw, ok := envelope["method"]
	if !ok {
		return httpErr(http.StatusBadRequest, "missing JSON-RPC method")
	}
	var method string
	if err := json.Unmarshal(methodRaw, &method); err != nil || method == "" {
		return httpErr(http.StatusBadRequest, "invalid JSON-RPC method")
	}
	sessionID := strings.TrimSpace(r.Header.Get("Mcp-Session-Id"))
	if len(sessionID) > mcpMaxSessionIDLength {
		return httpErr(http.StatusBadRequest, "invalid MCP session id")
	}
	if method == "initialize" && sessionID == "" {
		newID, result, err := a.mcp.newSession(r.Context(), actx.UserID, trimmed)
		if err != nil {
			return err
		}
		w.Header().Set("Mcp-Session-Id", newID)
		writeMcpResult(w, result)
		return nil
	}
	if sessionID == "" {
		return httpErr(http.StatusBadRequest, "Mcp-Session-Id header is required")
	}
	result, err := a.mcp.callSession(r.Context(), actx.UserID, sessionID, trimmed)
	if err != nil {
		return err
	}
	writeMcpResult(w, result)
	return nil
}

func (a *App) handleMcpDelete(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	sessionID := strings.TrimSpace(r.Header.Get("Mcp-Session-Id"))
	if sessionID == "" || len(sessionID) > mcpMaxSessionIDLength {
		return httpErr(http.StatusBadRequest, "invalid MCP session id")
	}
	a.mcp.closeSession(actx.UserID, sessionID)
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (a *App) handleListMcpTokens(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	rows, err := a.Store.Pool.Query(r.Context(), `SELECT id, name, created_at, last_used_at, revoked_at
		FROM mcp_tokens WHERE user_id = $1 AND (expires_at IS NULL OR expires_at > $2) ORDER BY created_at DESC, id ASC`, actx.UserID, time.Now().UnixMilli())
	if err != nil {
		return err
	}
	defer rows.Close()
	tokens := make([]mcpTokenJSON, 0)
	for rows.Next() {
		var t mcpTokenJSON
		var lastUsed, revoked sql.NullInt64
		if err := rows.Scan(&t.ID, &t.Name, &t.CreatedAt, &lastUsed, &revoked); err != nil {
			return err
		}
		t.LastUsedAt = nullInt64Ptr(lastUsed)
		t.RevokedAt = nullInt64Ptr(revoked)
		tokens = append(tokens, t)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"tokens": tokens})
	return nil
}

func (a *App) handleCreateMcpToken(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	body, err := readJSONObject(r)
	if err != nil {
		return err
	}
	name := strings.TrimSpace(optionalString(body, "name", 120))
	if name == "" {
		name = "MCP client"
	}
	id, err := auth.RandomID("mt_", 8)
	if err != nil {
		return err
	}
	token, err := auth.NewMcpToken()
	if err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	if _, err := a.Store.Pool.Exec(r.Context(), `INSERT INTO mcp_tokens (id, user_id, name, token_hash, created_at)
		VALUES ($1, $2, $3, $4, $5)`, id, actx.UserID, name, auth.HashToken(token), now); err != nil {
		return err
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"token": mcpTokenJSON{ID: id, Name: name, CreatedAt: now},
		"value": token,
	})
	return nil
}

func (a *App) handleRevokeMcpToken(w http.ResponseWriter, r *http.Request, actx *authContext, id string) error {
	if !idRE.MatchString(id) {
		return httpErr(http.StatusBadRequest, "invalid token id")
	}
	tag, err := a.Store.Pool.Exec(r.Context(),
		"UPDATE mcp_tokens SET revoked_at = $1 WHERE id = $2 AND user_id = $3 AND revoked_at IS NULL",
		time.Now().UnixMilli(), id, actx.UserID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return httpErr(http.StatusNotFound, "token not found")
	}
	writeJSON(w, http.StatusOK, map[string]bool{"revoked": true})
	return nil
}
