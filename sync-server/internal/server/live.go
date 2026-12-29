package server

import (
	"context"
	"encoding/json"
	"hash/fnv"
	"net/http"
	"strings"
	"sync"
	"time"

	"au-outline-sync/internal/auth"

	"github.com/coder/websocket"
)

const (
	liveMaxMessageBytes = 8192
	liveSendBuffer      = 128
	livePresenceColors  = 6
)

type liveTicket struct {
	OutlineID string
	UserID    string
	Username  string
	Role      string
	DeviceID  string
	ExpiresAt int64
}

type livePresence struct {
	NodeID *string `json:"nodeId"`
	Anchor int     `json:"anchor"`
	Focus  int     `json:"focus"`
	View   string  `json:"view"`
}

type liveOutbound struct {
	data        []byte
	closeReason string
}

type liveClient struct {
	id        string
	conn      *websocket.Conn
	outlineID string
	userID    string
	username  string
	role      string
	deviceID  string
	color     int
	presence  *livePresence
	send      chan liveOutbound
	cancel    context.CancelFunc
}

type liveInbound struct {
	Type   string  `json:"type"`
	NodeID *string `json:"nodeId"`
	Anchor int     `json:"anchor"`
	Focus  int     `json:"focus"`
	View   string  `json:"view"`
}

type liveHub struct {
	mu      sync.RWMutex
	rooms   map[string]map[*liveClient]struct{}
	tickets map[string]liveTicket
}

func newLiveHub() *liveHub {
	return &liveHub{
		rooms:   make(map[string]map[*liveClient]struct{}),
		tickets: make(map[string]liveTicket),
	}
}

func liveColorFor(userID string) int {
	h := fnv.New32a()
	_, _ = h.Write([]byte(userID))
	return int(h.Sum32() % livePresenceColors)
}

func (h *liveHub) issueTicket(token string, t liveTicket) {
	now := time.Now().UnixMilli()
	h.mu.Lock()
	defer h.mu.Unlock()
	for key, existing := range h.tickets {
		if existing.ExpiresAt <= now {
			delete(h.tickets, key)
		}
	}
	if len(h.tickets) > 10000 {
		// Avoid unbounded growth under a ticket flood; active connections are unaffected.
		for key := range h.tickets {
			delete(h.tickets, key)
			if len(h.tickets) <= 5000 {
				break
			}
		}
	}
	h.tickets[token] = t
}

func (h *liveHub) consumeTicket(token, outlineID string) (liveTicket, bool) {
	if token == "" || len(token) > 256 {
		return liveTicket{}, false
	}
	now := time.Now().UnixMilli()
	h.mu.Lock()
	defer h.mu.Unlock()
	t, ok := h.tickets[token]
	if !ok {
		return liveTicket{}, false
	}
	delete(h.tickets, token)
	if t.ExpiresAt <= now || t.OutlineID != outlineID {
		return liveTicket{}, false
	}
	return t, true
}

func (h *liveHub) add(c *liveClient) {
	h.mu.Lock()
	defer h.mu.Unlock()
	room := h.rooms[c.outlineID]
	if room == nil {
		room = make(map[*liveClient]struct{})
		h.rooms[c.outlineID] = room
	}
	room[c] = struct{}{}
}

func (h *liveHub) remove(c *liveClient) {
	existed := false
	h.mu.Lock()
	room := h.rooms[c.outlineID]
	if room != nil {
		if _, ok := room[c]; ok {
			delete(room, c)
			existed = true
		}
		if len(room) == 0 {
			delete(h.rooms, c.outlineID)
		}
	}
	h.mu.Unlock()
	if existed {
		h.broadcast(c.outlineID, map[string]any{"type": "left", "clientId": c.id}, c.id)
	}
}

func (h *liveHub) peers(outlineID, exceptID string) []map[string]any {
	h.mu.RLock()
	defer h.mu.RUnlock()
	out := make([]map[string]any, 0)
	for c := range h.rooms[outlineID] {
		if c.id == exceptID || c.presence == nil {
			continue
		}
		out = append(out, presencePayload(c, c.presence))
	}
	return out
}

func presencePayload(c *liveClient, p *livePresence) map[string]any {
	return map[string]any{
		"type":     "presence",
		"clientId": c.id,
		"userId":   c.userID,
		"username": c.username,
		"color":    c.color,
		"nodeId":   p.NodeID,
		"anchor":   p.Anchor,
		"focus":    p.Focus,
		"view":     p.View,
	}
}

func (h *liveHub) updatePresence(c *liveClient, msg liveInbound) {
	if msg.Anchor < 0 || msg.Focus < 0 || msg.Anchor > 1_000_000 || msg.Focus > 1_000_000 {
		return
	}
	if msg.NodeID != nil && len(*msg.NodeID) > 128 {
		return
	}
	view := msg.View
	switch view {
	case "outline", "kanban", "tasks":
	default:
		view = "outline"
	}
	p := &livePresence{NodeID: msg.NodeID, Anchor: msg.Anchor, Focus: msg.Focus, View: view}
	h.mu.Lock()
	c.presence = p
	payload := presencePayload(c, p)
	recipients := make([]*liveClient, 0)
	for peer := range h.rooms[c.outlineID] {
		if peer.id != c.id {
			recipients = append(recipients, peer)
		}
	}
	h.mu.Unlock()
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	for _, peer := range recipients {
		peer.trySend(liveOutbound{data: data})
	}
}

func (h *liveHub) broadcast(outlineID string, payload any, exceptID string) {
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	h.mu.RLock()
	recipients := make([]*liveClient, 0)
	for c := range h.rooms[outlineID] {
		if c.id != exceptID {
			recipients = append(recipients, c)
		}
	}
	h.mu.RUnlock()
	for _, c := range recipients {
		c.trySend(liveOutbound{data: data})
	}
}

// notifyUpdate wakes live sockets to pull the new cursor immediately.
func (h *liveHub) notifyUpdate(outlineID string, cursor int64, userID string) {
	h.broadcast(outlineID, map[string]any{
		"type":   "update",
		"cursor": cursor,
		"userId": userID,
	}, "")
}

func (h *liveHub) roleChanged(outlineID, userID, role string) {
	data, err := json.Marshal(map[string]any{"type": "role", "role": role})
	if err != nil {
		return
	}
	h.mu.Lock()
	targets := make([]*liveClient, 0)
	for c := range h.rooms[outlineID] {
		if c.userID == userID {
			c.role = role
			targets = append(targets, c)
		}
	}
	h.mu.Unlock()
	for _, c := range targets {
		c.trySend(liveOutbound{data: data})
	}
}

func (h *liveHub) revoked(outlineID, userID string) {
	data, _ := json.Marshal(map[string]any{"type": "revoked"})
	h.mu.Lock()
	room := h.rooms[outlineID]
	var targets []*liveClient
	for c := range room {
		if c.userID == userID {
			targets = append(targets, c)
			delete(room, c)
		}
	}
	if len(room) == 0 {
		delete(h.rooms, outlineID)
	}
	h.mu.Unlock()
	for _, c := range targets {
		c.trySend(liveOutbound{data: data, closeReason: "revoked"})
	}
	for _, c := range targets {
		h.broadcast(outlineID, map[string]any{"type": "left", "clientId": c.id}, "")
	}
}

func (h *liveHub) deleted(outlineID string) {
	data, _ := json.Marshal(map[string]any{"type": "deleted"})
	h.mu.Lock()
	room := h.rooms[outlineID]
	targets := make([]*liveClient, 0, len(room))
	for c := range room {
		targets = append(targets, c)
	}
	delete(h.rooms, outlineID)
	h.mu.Unlock()
	for _, c := range targets {
		c.trySend(liveOutbound{data: data, closeReason: "deleted"})
	}
}

func (h *liveHub) reset() {
	h.mu.Lock()
	var clients []*liveClient
	for _, room := range h.rooms {
		for c := range room {
			clients = append(clients, c)
		}
	}
	h.rooms = make(map[string]map[*liveClient]struct{})
	h.tickets = make(map[string]liveTicket)
	h.mu.Unlock()
	for _, c := range clients {
		c.cancel()
	}
}

func (c *liveClient) trySend(out liveOutbound) {
	select {
	case c.send <- out:
	default:
		// A stalled client loses presence frames; control frames still disconnect it.
		if out.closeReason != "" {
			c.cancel()
		}
	}
}

func (h *liveHub) writeLoop(ctx context.Context, c *liveClient) {
	for {
		select {
		case <-ctx.Done():
			return
		case out := <-c.send:
			writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			err := c.conn.Write(writeCtx, websocket.MessageText, out.data)
			cancel()
			if err != nil {
				c.cancel()
				return
			}
			if out.closeReason != "" {
				_ = c.conn.Close(websocket.StatusPolicyViolation, out.closeReason)
				c.cancel()
				return
			}
		}
	}
}

func liveOriginAllowed(r *http.Request, cfgConfigOrigin string) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" || origin == cfgConfigOrigin {
		return true
	}
	// Tauri webviews and local dev servers do not share the web PublicURL origin;
	// WebSocket auth still requires a single-use ticket from an authenticated API call.
	if strings.HasPrefix(origin, "tauri://") || origin == "http://tauri.localhost" || origin == "https://tauri.localhost" {
		return true
	}
	if strings.HasPrefix(origin, "http://localhost:") || strings.HasPrefix(origin, "http://127.0.0.1:") {
		return true
	}
	return false
}

func (a *App) handleLiveWebSocket(w http.ResponseWriter, r *http.Request, outlineID string) error {
	if !idRE.MatchString(outlineID) {
		return httpErr(http.StatusBadRequest, "invalid outline id")
	}
	if err := methodNotAllowed(r, http.MethodGet); err != nil {
		return err
	}
	if !liveOriginAllowed(r, allowedOrigin(r, a.Config)) {
		return httpErr(http.StatusForbidden, "origin not allowed")
	}
	ticket, ok := a.live.consumeTicket(r.URL.Query().Get("ticket"), outlineID)
	if !ok {
		return httpErr(http.StatusUnauthorized, "invalid live ticket")
	}
	access, err := a.requireOutlineAccess(r.Context(), a.Store.Pool, ticket.UserID, outlineID, memberRoleViewer)
	if err != nil {
		return err
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		// Accept has already written the handshake error response.
		return nil
	}
	conn.SetReadLimit(liveMaxMessageBytes)
	id, err := auth.RandomID("lc_", 8)
	if err != nil {
		_ = conn.Close(websocket.StatusInternalError, "server error")
		return nil
	}
	ctx, cancel := context.WithCancel(r.Context())
	c := &liveClient{
		id:        id,
		conn:      conn,
		outlineID: outlineID,
		userID:    ticket.UserID,
		username:  ticket.Username,
		role:      access.Role,
		deviceID:  ticket.DeviceID,
		color:     liveColorFor(ticket.UserID),
		send:      make(chan liveOutbound, liveSendBuffer),
		cancel:    cancel,
	}
	a.live.add(c)
	welcome, _ := json.Marshal(map[string]any{
		"type":     "welcome",
		"clientId": c.id,
		"color":    c.color,
		"role":     access.Role,
		"peers":    a.live.peers(outlineID, c.id),
	})
	c.trySend(liveOutbound{data: welcome})
	go a.live.writeLoop(ctx, c)
	defer func() {
		cancel()
		a.live.remove(c)
		_ = conn.CloseNow()
	}()
	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			return nil
		}
		if typ != websocket.MessageText || len(data) > liveMaxMessageBytes {
			continue
		}
		var msg liveInbound
		if err := json.Unmarshal(data, &msg); err != nil {
			continue
		}
		switch msg.Type {
		case "presence":
			a.live.updatePresence(c, msg)
		case "ping":
			pong, _ := json.Marshal(map[string]any{"type": "pong"})
			c.trySend(liveOutbound{data: pong})
		}
	}
}

func (a *App) liveNotifyUpdate(outlineID string, cursor int64, userID string) {
	if a.live != nil {
		a.live.notifyUpdate(outlineID, cursor, userID)
	}
}
