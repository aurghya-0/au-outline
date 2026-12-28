package server

import (
	"database/sql"
	"net/http"
	"regexp"
	"time"
)

var idRE = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func (a *App) routeDevices(w http.ResponseWriter, r *http.Request, seg []string, actx *authContext) error {
	switch {
	case len(seg) == 2 && r.Method == http.MethodGet:
		return a.listDevices(w, r, actx)
	case len(seg) == 2 && r.Method == http.MethodPost:
		return a.createDeviceHandler(w, r, actx)
	case len(seg) == 2:
		return httpErr(http.StatusMethodNotAllowed, "method not allowed")
	case len(seg) == 3 && r.Method == http.MethodDelete:
		id := seg[2]
		if !idRE.MatchString(id) {
			return httpErr(http.StatusBadRequest, "invalid device id")
		}
		tag, err := a.Store.Pool.Exec(r.Context(),
			"UPDATE devices SET revoked_at = $1 WHERE id = $2 AND user_id = $3 AND revoked_at IS NULL",
			time.Now().UnixMilli(), id, actx.UserID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return httpErr(http.StatusNotFound, "device not found")
		}
		writeJSON(w, http.StatusOK, map[string]bool{"revoked": true})
		return nil
	default:
		return httpErr(http.StatusNotFound, "not found")
	}
}

func (a *App) listDevices(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	rows, err := a.Store.Pool.Query(r.Context(), `SELECT id, name, created_at, last_seen_at, revoked_at
		FROM devices WHERE user_id = $1 ORDER BY created_at DESC, id ASC`, actx.UserID)
	if err != nil {
		return err
	}
	defer rows.Close()
	devices := make([]deviceJSON, 0)
	for rows.Next() {
		var d deviceJSON
		var lastSeen, revoked sql.NullInt64
		if err := rows.Scan(&d.ID, &d.Name, &d.CreatedAt, &lastSeen, &revoked); err != nil {
			return err
		}
		d.LastSeenAt = nullInt64Ptr(lastSeen)
		d.RevokedAt = nullInt64Ptr(revoked)
		devices = append(devices, d)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"devices": devices})
	return nil
}

func (a *App) createDeviceHandler(w http.ResponseWriter, r *http.Request, actx *authContext) error {
	body, err := readJSONObject(r)
	if err != nil {
		return err
	}
	name := optionalString(body, "name", 120)
	device, token, err := a.createDevice(r.Context(), a.Store.Pool, actx.UserID, name)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"device": device,
		"token":  token,
	})
	return nil
}
