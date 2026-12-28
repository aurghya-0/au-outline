import { useCallback, useEffect, useState } from "react";
import {
  fetchAdminOverview,
  isSuperadminUser,
  setAdminUserDisabled,
  updateAdminUserRole,
} from "../sync/auth";
import type { AdminOverview, AdminUserSummary, AuthUser, UserRole } from "../sync/auth";

interface AdminPanelProps {
  baseUrl: string;
  currentUser: AuthUser;
}

const ROLES: UserRole[] = ["user", "admin", "superadmin"];

function roleLabel(role: UserRole): string {
  return role === "superadmin" ? "Superadmin" : role === "admin" ? "Admin" : "User";
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = value >= 100 || unit === 0 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

function formatWhen(timestamp: number | null): string {
  if (!timestamp) return "—";
  return new Date(timestamp).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function quotaPercent(used: number, quota: number): string {
  if (!quota || quota <= 0) return "—";
  const percent = (used / quota) * 100;
  if (percent > 0 && percent < 1) return "<1%";
  return `${Math.min(100, Math.round(percent))}%`;
}

export function AdminPanel({ baseUrl, currentUser }: AdminPanelProps) {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [roleDrafts, setRoleDrafts] = useState<Record<string, UserRole>>({});
  const [confirmDisableId, setConfirmDisableId] = useState<string | null>(null);

  const canManage = isSuperadminUser(currentUser);

  const load = useCallback(
    async (initial: boolean) => {
      if (initial) setLoading(true);
      else setRefreshing(true);
      setError(null);
      try {
        const next = await fetchAdminOverview(baseUrl);
        setOverview(next);
        setRoleDrafts({});
        setConfirmDisableId(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [baseUrl],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchAdminOverview(baseUrl)
      .then((next) => {
        if (cancelled) return;
        setOverview(next);
        setRoleDrafts({});
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [baseUrl]);

  const runAction = async (key: string, action: () => Promise<void>, success: string) => {
    setBusyId(key);
    setError(null);
    setMessage(null);
    try {
      await action();
      await load(false);
      setMessage(success);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const saveRole = (user: AdminUserSummary) => {
    const nextRole = roleDrafts[user.id] ?? user.role;
    if (nextRole === user.role) return;
    void runAction(
      user.id,
      () => updateAdminUserRole(baseUrl, user.id, nextRole),
      `${user.username} is now ${roleLabel(nextRole).toLowerCase()}`,
    );
  };

  const toggleDisabled = (user: AdminUserSummary) => {
    const disable = user.disabledAt === null;
    void runAction(
      user.id,
      () => setAdminUserDisabled(baseUrl, user.id, disable),
      disable
        ? `${user.username} disabled; sessions and devices revoked`
        : `${user.username} enabled`,
    );
  };

  const server = overview?.server;
  const quota = server?.quotaBytes ?? 0;

  return (
    <section className="settings-panel admin-panel" aria-labelledby="settings-admin-title">
      <div className="admin-heading-row">
        <div>
          <h2 id="settings-admin-title">Admin</h2>
          <p className="hint">
            Signed in as <strong>{currentUser.username}</strong> ({roleLabel(currentUser.role)}).
            {canManage
              ? " Manage roles and account access, and review server storage."
              : " Server insights are read-only for admins."}
          </p>
        </div>
        <button
          type="button"
          className="secondary admin-refresh"
          disabled={loading || refreshing || busyId !== null}
          onClick={() => void load(false)}
        >
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {message && (
        <p className="settings-message admin-message" role="status">
          {message}
        </p>
      )}
      {error && (
        <div className="form-error admin-error" role="alert">
          <span>{error}</span>
          {!overview && (
            <button
              type="button"
              className="secondary admin-mini-button"
              disabled={loading}
              onClick={() => void load(true)}
            >
              Retry
            </button>
          )}
        </div>
      )}

      {loading && !overview && (
        <div className="admin-skeleton" role="status" aria-label="Loading admin insights">
          <span className="admin-skeleton-line admin-skeleton-title" />
          <span className="admin-skeleton-line" />
          <span className="admin-skeleton-line admin-skeleton-short" />
          <span className="admin-skeleton-line admin-skeleton-table" />
          <span className="admin-skeleton-line admin-skeleton-table" />
          <span className="admin-skeleton-line admin-skeleton-table" />
        </div>
      )}

      {overview && server && (
        <>
          <div className="admin-summary" aria-label="Server summary">
            <div className="admin-stat">
              <span className="admin-stat-label">Users</span>
              <span className="admin-stat-value admin-mono">
                {server.activeUserCount}/{server.userCount}
              </span>
              <span className="admin-stat-note">
                active · {server.disabledUserCount} disabled · {server.adminCount} admins
              </span>
            </div>
            <div className="admin-stat">
              <span className="admin-stat-label">Logical storage</span>
              <span className="admin-stat-value admin-mono">
                {formatBytes(server.totalStorageBytes)}
              </span>
              <span className="admin-stat-note">
                disk {formatBytes(server.blobDiskBytes)} · {server.blobFileCount} blob files
              </span>
            </div>
            <div className="admin-stat">
              <span className="admin-stat-label">Outlines</span>
              <span className="admin-stat-value admin-mono">{server.totalOutlineCount}</span>
              <span className="admin-stat-note">
                {server.totalDeletedOutlines} tombstoned · {server.tombstoneDays}d retention
              </span>
            </div>
            <div className="admin-stat">
              <span className="admin-stat-label">Sessions</span>
              <span className="admin-stat-value admin-mono">{server.totalSessionCount}</span>
              <span className="admin-stat-note">
                {server.totalDeviceCount} desktop devices
              </span>
            </div>
          </div>
          <p className="admin-note">
            Per-user storage is logical bytes referenced by updates and snapshots (quota basis);
            disk storage is the deduplicated blob files on the server. Updated{" "}
            {formatWhen(overview.generatedAt)}.
          </p>

          <div className="admin-section-head">
            <h3>Users</h3>
            <span className="admin-count admin-mono">{overview.users.length}</span>
          </div>

          {overview.users.length === 0 ? (
            <p className="hint">No accounts yet.</p>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-users-table" aria-label="Server users">
                <thead>
                  <tr>
                    <th scope="col">User</th>
                    <th scope="col">Storage</th>
                    <th scope="col">Outlines</th>
                    <th scope="col">Activity</th>
                    <th scope="col">{canManage ? "Role / access" : "Role"}</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.users.map((user) => {
                    const isSelf = user.id === currentUser.id;
                    const draftRole = roleDrafts[user.id] ?? user.role;
                    const roleChanged = draftRole !== user.role;
                    const rowBusy = busyId === user.id;
                    const confirming = confirmDisableId === user.id;
                    const disabled = user.disabledAt !== null;
                    return (
                      <tr key={user.id} className={disabled ? "admin-user-disabled" : undefined}>
                        <td>
                          <div className="admin-user-cell">
                            <span className="admin-user-name">
                              {user.username}
                              {isSelf && <span className="admin-self-tag">you</span>}
                            </span>
                            <span className="admin-badges">
                              <span className={`admin-role-badge ${user.role}`}>
                                {roleLabel(user.role)}
                              </span>
                              {disabled && (
                                <span className="admin-disabled-badge">Disabled</span>
                              )}
                            </span>
                            <span className="admin-sub">
                              joined {formatWhen(user.createdAt)}
                            </span>
                          </div>
                        </td>
                        <td>
                          <span
                            className="admin-storage-cell"
                            title={`${formatBytes(user.updateBytes)} updates (${user.updateCount}) + ${formatBytes(user.snapshotBytes)} snapshots (${user.snapshotCount})`}
                          >
                            <span className="admin-mono admin-storage-total">
                              {formatBytes(user.storageBytes)}
                            </span>
                            <span className="admin-sub">
                              {quotaPercent(user.storageBytes, quota)} of{" "}
                              {quota > 0 ? formatBytes(quota) : "unlimited"} quota
                            </span>
                            <span className="admin-sub admin-breakdown">
                              {formatBytes(user.updateBytes)} updates ·{" "}
                              {formatBytes(user.snapshotBytes)} snapshots
                            </span>
                          </span>
                        </td>
                        <td>
                          <span className="admin-mono">{user.outlineCount}</span>
                          <span className="admin-sub">
                            {user.deletedOutlineCount} deleted
                          </span>
                        </td>
                        <td>
                          <span className="admin-activity">
                            <span className="admin-mono">
                              {user.activeSessionCount} sessions · {user.activeDeviceCount} devices
                            </span>
                            <span className="admin-sub">
                              {user.lastActiveAt ? (
                                <time dateTime={new Date(user.lastActiveAt).toISOString()}>
                                  active {formatWhen(user.lastActiveAt)}
                                </time>
                              ) : (
                                "no activity yet"
                              )}
                            </span>
                          </span>
                        </td>
                        <td>
                          {canManage ? (
                            <div className="admin-manage-cell">
                              <div className="admin-role-control">
                                <select
                                  aria-label={`Role for ${user.username}`}
                                  value={draftRole}
                                  disabled={isSelf || rowBusy}
                                  onChange={(event) => {
                                    const nextRole = event.target.value as UserRole;
                                    setRoleDrafts((prev) => ({
                                      ...prev,
                                      [user.id]: nextRole,
                                    }));
                                  }}
                                >
                                  {ROLES.map((role) => (
                                    <option key={role} value={role}>
                                      {roleLabel(role)}
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  className="secondary admin-mini-button"
                                  aria-label={`Save role for ${user.username}`}
                                  disabled={!roleChanged || rowBusy || isSelf}
                                  onClick={() => saveRole(user)}
                                >
                                  Save
                                </button>
                              </div>
                              <div className="admin-access-control">
                                {isSelf ? (
                                  <span className="admin-sub">Current account</span>
                                ) : disabled ? (
                                  <button
                                    type="button"
                                    className="secondary admin-mini-button"
                                    aria-label={`Enable ${user.username}`}
                                    disabled={rowBusy}
                                    onClick={() => toggleDisabled(user)}
                                  >
                                    Enable
                                  </button>
                                ) : confirming ? (
                                  <>
                                    <span className="admin-confirm-text">
                                      Revoke sessions and devices?
                                    </span>
                                    <button
                                      type="button"
                                      className="secondary admin-mini-button"
                                      aria-label={`Cancel disable ${user.username}`}
                                      disabled={rowBusy}
                                      onClick={() => setConfirmDisableId(null)}
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      className="secondary danger admin-mini-button"
                                      aria-label={`Confirm disable ${user.username}`}
                                      disabled={rowBusy}
                                      onClick={() => toggleDisabled(user)}
                                    >
                                      Disable
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    className="secondary admin-mini-button"
                                    aria-label={`Disable ${user.username}`}
                                    disabled={rowBusy}
                                    onClick={() => setConfirmDisableId(user.id)}
                                  >
                                    Disable
                                  </button>
                                )}
                              </div>
                            </div>
                          ) : (
                            <span className={`admin-role-badge ${user.role}`}>
                              {roleLabel(user.role)}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
