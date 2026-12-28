package auth

import "strings"

const (
	RoleUser       = "user"
	RoleAdmin      = "admin"
	RoleSuperadmin = "superadmin"
)

func NormalizeRole(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

func ValidRole(role string) bool {
	switch role {
	case RoleUser, RoleAdmin, RoleSuperadmin:
		return true
	default:
		return false
	}
}

func IsAdminRole(role string) bool {
	return role == RoleAdmin || role == RoleSuperadmin
}
