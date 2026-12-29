package server

import (
	"context"
	"database/sql"
	"errors"
	"net/http"

	"au-outline-sync/internal/store"

	"github.com/jackc/pgx/v5"
)

const (
	memberRoleOwner  = "owner"
	memberRoleEditor = "editor"
	memberRoleViewer = "viewer"
)

func roleRank(role string) int {
	switch role {
	case memberRoleOwner:
		return 3
	case memberRoleEditor:
		return 2
	case memberRoleViewer:
		return 1
	default:
		return 0
	}
}

func validGrantRole(role string) bool {
	return role == memberRoleEditor || role == memberRoleViewer
}

type outlineAccess struct {
	Role    string
	OwnerID string
	Deleted bool
}

// requireOutlineAccess returns the caller's membership role for outlineID. Non-members
// get the same 404 as a missing outline so ids cannot be probed.
func (a *App) outlineMembership(ctx context.Context, q store.Querier, userID, outlineID string) (outlineAccess, error) {
	var ownerID string
	var deletedAt sql.NullInt64
	var memberRole sql.NullString
	err := q.QueryRow(ctx, `SELECT o.owner_id, o.deleted_at, m.role
		FROM outlines o LEFT JOIN outline_members m ON m.outline_id = o.id AND m.user_id = $2
		WHERE o.id = $1`, outlineID, userID).Scan(&ownerID, &deletedAt, &memberRole)
	if errors.Is(err, pgx.ErrNoRows) {
		return outlineAccess{}, httpErr(http.StatusNotFound, "outline not found")
	}
	if err != nil {
		return outlineAccess{}, err
	}
	if !memberRole.Valid {
		return outlineAccess{}, httpErr(http.StatusNotFound, "outline not found")
	}
	return outlineAccess{Role: memberRole.String, OwnerID: ownerID, Deleted: deletedAt.Valid}, nil
}

func (a *App) requireOutlineAccess(ctx context.Context, q store.Querier, userID, outlineID string, minRole string) (outlineAccess, error) {
	access, err := a.outlineMembership(ctx, q, userID, outlineID)
	if err != nil {
		return outlineAccess{}, err
	}
	if roleRank(access.Role) < roleRank(minRole) {
		return outlineAccess{}, httpErr(http.StatusForbidden, "insufficient outline permission")
	}
	if access.Deleted && minRole != memberRoleOwner {
		return outlineAccess{}, httpErr(http.StatusGone, "outline deleted")
	}
	return access, nil
}

func (a *App) hasOutlineMembership(ctx context.Context, userID, outlineID string) (bool, error) {
	var ok bool
	err := a.Store.Pool.QueryRow(ctx, `SELECT EXISTS(
		SELECT 1 FROM outline_members WHERE outline_id = $1 AND user_id = $2
	)`, outlineID, userID).Scan(&ok)
	return ok, err
}
