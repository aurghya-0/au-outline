package server

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"au-outline-sync/internal/auth"

	"github.com/jackc/pgx/v5"
)

const (
	adminRateLimit  = 120
	adminRateWindow = time.Minute
)

type adminUserSummary struct {
	ID                  string `json:"id"`
	Username            string `json:"username"`
	Role                string `json:"role"`
	CreatedAt           int64  `json:"createdAt"`
	DisabledAt          *int64 `json:"disabledAt"`
	StorageBytes        int64  `json:"storageBytes"`
	UpdateBytes         int64  `json:"updateBytes"`
	SnapshotBytes       int64  `json:"snapshotBytes"`
	UpdateCount         int64  `json:"updateCount"`
	SnapshotCount       int64  `json:"snapshotCount"`
	OutlineCount        int64  `json:"outlineCount"`
	DeletedOutlineCount int64  `json:"deletedOutlineCount"`
	ActiveSessionCount  int64  `json:"activeSessionCount"`
	ActiveDeviceCount   int64  `json:"activeDeviceCount"`
	LastActiveAt        *int64 `json:"lastActiveAt"`
}

type adminServerSummary struct {
	UserCount            int64 `json:"userCount"`
	ActiveUserCount      int64 `json:"activeUserCount"`
	DisabledUserCount    int64 `json:"disabledUserCount"`
	AdminCount           int64 `json:"adminCount"`
	SuperadminCount      int64 `json:"superadminCount"`
	TotalStorageBytes    int64 `json:"totalStorageBytes"`
	TotalUpdateBytes     int64 `json:"totalUpdateBytes"`
	TotalSnapshotBytes   int64 `json:"totalSnapshotBytes"`
	TotalOutlineCount    int64 `json:"totalOutlineCount"`
	TotalDeletedOutlines int64 `json:"totalDeletedOutlines"`
	TotalSessionCount    int64 `json:"totalSessionCount"`
	TotalDeviceCount     int64 `json:"totalDeviceCount"`
	BlobDiskBytes        int64 `json:"blobDiskBytes"`
	BlobFileCount        int64 `json:"blobFileCount"`
	QuotaBytes           int64 `json:"quotaBytes"`
	SignupEnabled        bool  `json:"signupEnabled"`
	TombstoneDays        int   `json:"tombstoneDays"`
}

type adminOverview struct {
	GeneratedAt int64              `json:"generatedAt"`
	Server      adminServerSummary `json:"server"`
	Users       []adminUserSummary `json:"users"`
}

func (a *App) routeAdmin(w http.ResponseWriter, r *http.Request, seg []string, ip string) error {
	if ok, retry := a.Limiter.Allow("admin:"+ip, adminRateLimit, adminRateWindow); !ok {
		rateLimited(w, retry, "too many admin requests; try again later")
		return nil
	}
	if len(seg) < 3 {
		return httpErr(http.StatusNotFound, "not found")
	}
	switch seg[2] {
	case "overview":
		if len(seg) != 3 {
			return httpErr(http.StatusNotFound, "not found")
		}
		if err := methodNotAllowed(r, http.MethodGet); err != nil {
			return err
		}
		if _, err := a.requireAdmin(r); err != nil {
			return err
		}
		overview, err := a.loadAdminOverview(r.Context())
		if err != nil {
			return err
		}
		writeJSON(w, http.StatusOK, overview)
		return nil
	case "users":
		if len(seg) != 5 {
			return httpErr(http.StatusNotFound, "not found")
		}
		userID := seg[3]
		if !idRE.MatchString(userID) {
			return httpErr(http.StatusBadRequest, "invalid user id")
		}
		switch seg[4] {
		case "role":
			if err := methodNotAllowed(r, http.MethodPatch); err != nil {
				return err
			}
			actx, err := a.requireSuperadmin(r)
			if err != nil {
				return err
			}
			return a.handleAdminSetRole(w, r, actx, userID)
		case "disable", "enable":
			if err := methodNotAllowed(r, http.MethodPost); err != nil {
				return err
			}
			actx, err := a.requireSuperadmin(r)
			if err != nil {
				return err
			}
			return a.handleAdminSetDisabled(w, r, actx, userID, seg[4] == "disable")
		default:
			return httpErr(http.StatusNotFound, "not found")
		}
	default:
		return httpErr(http.StatusNotFound, "not found")
	}
}

func (a *App) requireAdmin(r *http.Request) (*authContext, error) {
	actx, err := a.requireSession(r)
	if err != nil {
		return nil, err
	}
	if !auth.IsAdminRole(actx.Role) {
		return nil, httpErr(http.StatusForbidden, "admin access required")
	}
	return actx, nil
}

func (a *App) requireSuperadmin(r *http.Request) (*authContext, error) {
	actx, err := a.requireSession(r)
	if err != nil {
		return nil, err
	}
	if actx.Role != auth.RoleSuperadmin {
		return nil, httpErr(http.StatusForbidden, "superadmin access required")
	}
	return actx, nil
}

func (a *App) loadAdminOverview(ctx context.Context) (adminOverview, error) {
	now := time.Now().UnixMilli()
	rows, err := a.Store.Pool.Query(ctx, `
		SELECT u.id, u.username, u.role, u.created_at, u.disabled_at,
			COALESCE(o.outline_count, 0), COALESCE(o.deleted_outline_count, 0),
			COALESCE(us.update_count, 0) + COALESCE(pu.update_count, 0),
			COALESCE(us.update_bytes, 0) + COALESCE(pu.update_bytes, 0),
			COALESCE(ss.snapshot_count, 0) + COALESCE(ps.snapshot_count, 0),
			COALESCE(ss.snapshot_bytes, 0) + COALESCE(ps.snapshot_bytes, 0),
			COALESCE(se.session_count, 0),
			COALESCE(dv.active_device_count, 0),
			GREATEST(COALESCE(o.last_outline_at, 0), COALESCE(dv.last_device_at, 0), COALESCE(se.last_session_at, 0))
		FROM users u
		LEFT JOIN (
			SELECT owner_id AS user_id,
				COUNT(*) FILTER (WHERE deleted_at IS NULL) AS outline_count,
				COUNT(*) FILTER (WHERE deleted_at IS NOT NULL) AS deleted_outline_count,
				MAX(updated_at) AS last_outline_at
			FROM outlines GROUP BY owner_id
		) o ON o.user_id = u.id
		LEFT JOIN (
			SELECT o.owner_id AS user_id, COUNT(*) AS update_count, COALESCE(SUM(u.size), 0) AS update_bytes
			FROM outline_updates u JOIN outlines o ON o.id = u.outline_id GROUP BY o.owner_id
		) us ON us.user_id = u.id
		LEFT JOIN (
			SELECT o.owner_id AS user_id, COUNT(*) AS snapshot_count, COALESCE(SUM(s.size), 0) AS snapshot_bytes
			FROM snapshots s JOIN outlines o ON o.id = s.outline_id GROUP BY o.owner_id
		) ss ON ss.user_id = u.id
		LEFT JOIN (
			SELECT user_id, COUNT(*) AS update_count, COALESCE(SUM(size), 0) AS update_bytes
			FROM people_updates GROUP BY user_id
		) pu ON pu.user_id = u.id
		LEFT JOIN (
			SELECT user_id, COUNT(*) AS snapshot_count, COALESCE(SUM(size), 0) AS snapshot_bytes
			FROM people_snapshots GROUP BY user_id
		) ps ON ps.user_id = u.id
		LEFT JOIN (
			SELECT user_id, COUNT(*) AS session_count, MAX(created_at) AS last_session_at
			FROM sessions WHERE expires_at > $1 GROUP BY user_id
		) se ON se.user_id = u.id
		LEFT JOIN (
			SELECT user_id,
				COUNT(*) FILTER (WHERE revoked_at IS NULL) AS active_device_count,
				MAX(last_seen_at) AS last_device_at
			FROM devices GROUP BY user_id
		) dv ON dv.user_id = u.id
		ORDER BY (COALESCE(us.update_bytes, 0) + COALESCE(ss.snapshot_bytes, 0) +
			COALESCE(pu.update_bytes, 0) + COALESCE(ps.snapshot_bytes, 0)) DESC, u.created_at ASC`, now)
	if err != nil {
		return adminOverview{}, err
	}
	defer rows.Close()

	overview := adminOverview{GeneratedAt: now, Users: make([]adminUserSummary, 0)}
	server := adminServerSummary{
		QuotaBytes:    a.Config.QuotaBytes,
		SignupEnabled: a.Config.SignupEnabled,
		TombstoneDays: a.Config.TombstoneDays,
	}
	for rows.Next() {
		var u adminUserSummary
		var disabled sql.NullInt64
		var lastActive int64
		if err := rows.Scan(&u.ID, &u.Username, &u.Role, &u.CreatedAt, &disabled,
			&u.OutlineCount, &u.DeletedOutlineCount, &u.UpdateCount, &u.UpdateBytes,
			&u.SnapshotCount, &u.SnapshotBytes, &u.ActiveSessionCount, &u.ActiveDeviceCount, &lastActive); err != nil {
			return adminOverview{}, err
		}
		if disabled.Valid {
			v := disabled.Int64
			u.DisabledAt = &v
		}
		if lastActive > 0 {
			u.LastActiveAt = &lastActive
		}
		u.StorageBytes = u.UpdateBytes + u.SnapshotBytes
		overview.Users = append(overview.Users, u)
		server.UserCount++
		if u.DisabledAt == nil {
			server.ActiveUserCount++
		} else {
			server.DisabledUserCount++
		}
		if auth.IsAdminRole(u.Role) {
			server.AdminCount++
		}
		if u.Role == auth.RoleSuperadmin {
			server.SuperadminCount++
		}
		server.TotalStorageBytes += u.StorageBytes
		server.TotalUpdateBytes += u.UpdateBytes
		server.TotalSnapshotBytes += u.SnapshotBytes
		server.TotalOutlineCount += u.OutlineCount
		server.TotalDeletedOutlines += u.DeletedOutlineCount
		server.TotalSessionCount += u.ActiveSessionCount
		server.TotalDeviceCount += u.ActiveDeviceCount
	}
	if err := rows.Err(); err != nil {
		return adminOverview{}, err
	}
	blobBytes, blobFiles, err := a.blobDiskUsage()
	if err != nil {
		return adminOverview{}, err
	}
	server.BlobDiskBytes = blobBytes
	server.BlobFileCount = blobFiles
	overview.Server = server
	return overview, nil
}

func (a *App) blobDiskUsage() (int64, int64, error) {
	var bytes, files int64
	if a.Blobs == nil || a.Blobs.Root == "" {
		return 0, 0, nil
	}
	if _, err := os.Stat(a.Blobs.Root); err != nil {
		if os.IsNotExist(err) {
			return 0, 0, nil
		}
		return 0, 0, err
	}
	err := filepath.WalkDir(a.Blobs.Root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if os.IsNotExist(walkErr) {
				return nil
			}
			return walkErr
		}
		if d.IsDir() || !d.Type().IsRegular() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			if os.IsNotExist(err) {
				return nil
			}
			return err
		}
		files++
		bytes += info.Size()
		return nil
	})
	if err != nil && os.IsNotExist(err) {
		return 0, 0, nil
	}
	return bytes, files, err
}

func (a *App) handleAdminSetRole(w http.ResponseWriter, r *http.Request, actx *authContext, userID string) error {
	body, err := readJSONObject(r)
	if err != nil {
		return err
	}
	rawRole, err := requiredString(body, "role", 32)
	if err != nil {
		return err
	}
	role := auth.NormalizeRole(rawRole)
	if !auth.ValidRole(role) {
		return httpErr(http.StatusBadRequest, "role must be user, admin or superadmin")
	}
	var targetName, oldRole string
	err = a.Store.Tx(r.Context(), func(tx pgx.Tx) error {
		err := tx.QueryRow(r.Context(),
			"SELECT username, role FROM users WHERE id = $1 FOR UPDATE", userID).Scan(&targetName, &oldRole)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpErr(http.StatusNotFound, "user not found")
		}
		if err != nil {
			return err
		}
		if userID == actx.UserID && role != oldRole {
			return httpErr(http.StatusConflict, "cannot change your own role")
		}
		if oldRole == auth.RoleSuperadmin && role != auth.RoleSuperadmin {
			var otherSuperadmins int64
			if err := tx.QueryRow(r.Context(), `SELECT COUNT(*) FROM users
				WHERE role = 'superadmin' AND disabled_at IS NULL AND id <> $1`, userID).Scan(&otherSuperadmins); err != nil {
				return err
			}
			if otherSuperadmins == 0 {
				return httpErr(http.StatusConflict, "cannot demote the last superadmin")
			}
		}
		if oldRole == role {
			return nil
		}
		_, err = tx.Exec(r.Context(), "UPDATE users SET role = $1 WHERE id = $2", role, userID)
		return err
	})
	if err != nil {
		return err
	}
	log.Printf("[admin] %s set role of %s (%s) from %s to %s", actx.Username, targetName, userID, oldRole, role)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "role": role})
	return nil
}

func (a *App) handleAdminSetDisabled(w http.ResponseWriter, r *http.Request, actx *authContext, userID string, disable bool) error {
	var targetName, role string
	var alreadyDisabled bool
	err := a.Store.Tx(r.Context(), func(tx pgx.Tx) error {
		var disabled sql.NullInt64
		err := tx.QueryRow(r.Context(),
			`SELECT username, role, disabled_at FROM users WHERE id = $1 FOR UPDATE`, userID).
			Scan(&targetName, &role, &disabled)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpErr(http.StatusNotFound, "user not found")
		}
		if err != nil {
			return err
		}
		alreadyDisabled = disabled.Valid
		if disable {
			if userID == actx.UserID {
				return httpErr(http.StatusConflict, "cannot disable your own account")
			}
			if role == auth.RoleSuperadmin && !alreadyDisabled {
				var otherSuperadmins int64
				if err := tx.QueryRow(r.Context(), `SELECT COUNT(*) FROM users
					WHERE role = 'superadmin' AND disabled_at IS NULL AND id <> $1`, userID).Scan(&otherSuperadmins); err != nil {
					return err
				}
				if otherSuperadmins == 0 {
					return httpErr(http.StatusConflict, "cannot disable the last superadmin")
				}
			}
			now := time.Now().UnixMilli()
			if _, err := tx.Exec(r.Context(),
				"UPDATE users SET disabled_at = COALESCE(disabled_at, $1) WHERE id = $2", now, userID); err != nil {
				return err
			}
			if _, err := tx.Exec(r.Context(), "DELETE FROM sessions WHERE user_id = $1", userID); err != nil {
				return err
			}
			_, err = tx.Exec(r.Context(),
				"UPDATE devices SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL", now, userID)
			return err
		}
		_, err = tx.Exec(r.Context(), "UPDATE users SET disabled_at = NULL WHERE id = $1", userID)
		return err
	})
	if err != nil {
		return err
	}
	action := "enabled"
	if disable {
		action = "disabled"
	}
	log.Printf("[admin] %s %s user %s (%s)", actx.Username, action, targetName, userID)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "disabled": disable})
	return nil
}
