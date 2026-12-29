package server

import (
	"errors"
	"net/http"
	"time"

	"au-outline-sync/internal/auth"

	"github.com/jackc/pgx/v5"
)

const maxOutlineMembers = 50

type memberJSON struct {
	UserID   string `json:"userId"`
	Username string `json:"username"`
	Role     string `json:"role"`
	AddedAt  int64  `json:"addedAt"`
}

func (a *App) handleListMembers(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID string) error {
	if _, err := a.requireOutlineAccess(r.Context(), a.Store.Pool, actx.UserID, outlineID, memberRoleViewer); err != nil {
		return err
	}
	rows, err := a.Store.Pool.Query(r.Context(), `SELECT m.user_id, u.username, m.role, m.created_at
		FROM outline_members m JOIN users u ON u.id = m.user_id
		WHERE m.outline_id = $1 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, u.username ASC`, outlineID)
	if err != nil {
		return err
	}
	defer rows.Close()
	members := make([]memberJSON, 0)
	for rows.Next() {
		var m memberJSON
		if err := rows.Scan(&m.UserID, &m.Username, &m.Role, &m.AddedAt); err != nil {
			return err
		}
		members = append(members, m)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"members": members})
	return nil
}

func (a *App) handleAddMember(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID string) error {
	access, err := a.requireOutlineAccess(r.Context(), a.Store.Pool, actx.UserID, outlineID, memberRoleOwner)
	if err != nil {
		return err
	}
	if access.Deleted {
		return httpErr(http.StatusGone, "outline deleted")
	}
	body, err := readJSONObject(r)
	if err != nil {
		return err
	}
	rawUsername, err := requiredString(body, "username", auth.UsernameMaxLen)
	if err != nil {
		return err
	}
	username, err := auth.ValidateUsername(rawUsername)
	if err != nil {
		return httpErr(http.StatusBadRequest, err.Error())
	}
	role := memberRoleEditor
	if rawRole, ok := stringValue(body, "role"); ok && rawRole != "" {
		role = rawRole
	}
	if !validGrantRole(role) {
		return httpErr(http.StatusBadRequest, "role must be editor or viewer")
	}
	var targetID, targetName string
	err = a.Store.Pool.QueryRow(r.Context(), `SELECT id, username FROM users WHERE username = $1 AND disabled_at IS NULL`, username).Scan(&targetID, &targetName)
	if errors.Is(err, pgx.ErrNoRows) {
		return httpErr(http.StatusNotFound, "user not found")
	}
	if err != nil {
		return err
	}
	if targetID == actx.UserID {
		return httpErr(http.StatusBadRequest, "you already own this outline")
	}
	var memberCount int
	if err := a.Store.Pool.QueryRow(r.Context(), `SELECT COUNT(*) FROM outline_members WHERE outline_id = $1`, outlineID).Scan(&memberCount); err != nil {
		return err
	}
	if memberCount >= maxOutlineMembers {
		return httpErr(http.StatusConflict, "outline has too many members")
	}
	now := time.Now().UnixMilli()
	tag, err := a.Store.Pool.Exec(r.Context(), `INSERT INTO outline_members (outline_id, user_id, role, created_at)
		VALUES ($1, $2, $3, $4) ON CONFLICT (outline_id, user_id) DO NOTHING`,
		outlineID, targetID, role, now)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return httpErr(http.StatusConflict, "user is already a member")
	}
	a.live.roleChanged(outlineID, targetID, role)
	writeJSON(w, http.StatusCreated, map[string]any{
		"member": memberJSON{UserID: targetID, Username: targetName, Role: role, AddedAt: now},
	})
	return nil
}

func (a *App) handleUpdateMember(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID, targetID string) error {
	access, err := a.requireOutlineAccess(r.Context(), a.Store.Pool, actx.UserID, outlineID, memberRoleOwner)
	if err != nil {
		return err
	}
	if access.Deleted {
		return httpErr(http.StatusGone, "outline deleted")
	}
	if targetID == access.OwnerID {
		return httpErr(http.StatusBadRequest, "the owner's role cannot be changed")
	}
	body, err := readJSONObject(r)
	if err != nil {
		return err
	}
	role, ok := stringValue(body, "role")
	if !ok || !validGrantRole(role) {
		return httpErr(http.StatusBadRequest, "role must be editor or viewer")
	}
	var username string
	var addedAt int64
	err = a.Store.Pool.QueryRow(r.Context(), `UPDATE outline_members m SET role = $1
		FROM users u WHERE m.outline_id = $2 AND m.user_id = $3 AND u.id = m.user_id
		RETURNING u.username, m.created_at`, role, outlineID, targetID).Scan(&username, &addedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return httpErr(http.StatusNotFound, "member not found")
	}
	if err != nil {
		return err
	}
	a.live.roleChanged(outlineID, targetID, role)
	writeJSON(w, http.StatusOK, map[string]any{
		"member": memberJSON{UserID: targetID, Username: username, Role: role, AddedAt: addedAt},
	})
	return nil
}

func (a *App) handleRemoveMember(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID, targetID string) error {
	if targetID == "me" {
		targetID = actx.UserID
	}
	access, err := a.requireOutlineAccess(r.Context(), a.Store.Pool, actx.UserID, outlineID, memberRoleViewer)
	if err != nil {
		return err
	}
	if access.Role != memberRoleOwner && targetID != actx.UserID {
		return httpErr(http.StatusForbidden, "only the owner can remove members")
	}
	if targetID == access.OwnerID {
		return httpErr(http.StatusBadRequest, "the owner cannot leave; delete the outline instead")
	}
	tag, err := a.Store.Pool.Exec(r.Context(), `DELETE FROM outline_members WHERE outline_id = $1 AND user_id = $2`, outlineID, targetID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return httpErr(http.StatusNotFound, "member not found")
	}
	a.waiters.notify(outlineID)
	a.live.revoked(outlineID, targetID)
	w.WriteHeader(http.StatusNoContent)
	return nil
}

// handleLiveTicket exchanges a normal authenticated request for a short-lived,
// single-use ticket used by the WebSocket handshake.
func (a *App) handleLiveTicket(w http.ResponseWriter, r *http.Request, actx *authContext, outlineID string) error {
	access, err := a.requireOutlineAccess(r.Context(), a.Store.Pool, actx.UserID, outlineID, memberRoleViewer)
	if err != nil {
		return err
	}
	if access.Deleted {
		return httpErr(http.StatusGone, "outline deleted")
	}
	token, err := auth.RandomToken(24)
	if err != nil {
		return err
	}
	expiresAt := time.Now().Add(30 * time.Second).UnixMilli()
	a.live.issueTicket(token, liveTicket{
		OutlineID: outlineID,
		UserID:    actx.UserID,
		Username:  actx.Username,
		Role:      access.Role,
		DeviceID:  actx.DeviceID,
		ExpiresAt: expiresAt,
	})
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"ticket": token, "expiresAt": expiresAt, "role": access.Role})
	return nil
}
