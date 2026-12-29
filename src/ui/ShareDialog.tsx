import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type { OutlineMember, OutlineMemberRole, SyncApi } from "../sync/transport";

interface ShareDialogProps {
  api: SyncApi;
  outlineId: string;
  outlineTitle: string;
  role: OutlineMemberRole;
  encryptionEnabled: boolean;
  onClose: () => void;
  onLeft: () => void | Promise<void>;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function ShareDialog({
  api,
  outlineId,
  outlineTitle,
  role,
  encryptionEnabled,
  onClose,
  onLeft,
}: ShareDialogProps) {
  const [members, setMembers] = useState<OutlineMember[] | null>(null);
  const [username, setUsername] = useState("");
  const [inviteRole, setInviteRole] = useState<"editor" | "viewer">("editor");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const isOwner = role === "owner";

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void api
      .listMembers(outlineId)
      .then((list) => {
        if (!cancelled) setMembers(list);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(errorText(err));
          setMembers([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, outlineId]);

  const reload = async () => {
    const list = await api.listMembers(outlineId);
    setMembers(list);
  };

  const addMember = async (event: FormEvent) => {
    event.preventDefault();
    const name = username.trim();
    if (!name || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.addMember(outlineId, name, inviteRole);
      setUsername("");
      await reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const changeRole = async (member: OutlineMember, next: "editor" | "viewer") => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.updateMember(outlineId, member.userId, next);
      setMembers((prev) =>
        prev ? prev.map((item) => (item.userId === updated.userId ? updated : item)) : prev,
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const removeMember = async (member: OutlineMember) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.removeMember(outlineId, member.userId);
      setMembers((prev) => (prev ? prev.filter((item) => item.userId !== member.userId) : prev));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.removeMember(outlineId, "me");
      await onLeft();
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
      "button:not(:disabled), input:not(:disabled), select:not(:disabled)",
    );
    if (!focusables || focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal share-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Share outline"
        onKeyDown={onKeyDown}
      >
        <h2>Share “{outlineTitle || "Untitled"}”</h2>
        <p className="hint">
          {isOwner
            ? "Invite an existing account by username. Editors can edit and sync; viewers can only read."
            : "You have access to this shared outline. Leave to remove your local copy on this device."}
        </p>
        {encryptionEnabled && (
          <p className="share-note" role="note">
            End-to-end encrypted outlines cannot be shared yet — adding members is disabled until
            per-outline keys are available.
          </p>
        )}
        {isOwner && (
          <form className="share-add" onSubmit={(event) => void addMember(event)}>
            <label className="sr-only" htmlFor="share-username">
              Username to share with
            </label>
            <input
              id="share-username"
              className="share-input"
              aria-label="Username to share with"
              placeholder="username"
              autoComplete="off"
              spellCheck={false}
              value={username}
              disabled={busy || encryptionEnabled}
              onChange={(event) => setUsername(event.target.value)}
            />
            <label className="sr-only" htmlFor="share-role">
              Permission
            </label>
            <select
              id="share-role"
              aria-label="Member role"
              value={inviteRole}
              disabled={busy || encryptionEnabled}
              onChange={(event) => setInviteRole(event.target.value as "editor" | "viewer")}
            >
              <option value="editor">Editor</option>
              <option value="viewer">Viewer</option>
            </select>
            <button type="submit" className="primary" disabled={busy || encryptionEnabled || !username.trim()}>
              Add member
            </button>
          </form>
        )}
        {error && (
          <p className="share-error" role="alert">
            {error}
          </p>
        )}
        <div className="share-members-wrap">
          {members === null ? (
            <p className="hint">Loading members…</p>
          ) : members.length === 0 ? (
            <p className="hint">No members loaded.</p>
          ) : (
            <ul className="share-members" aria-label="Outline members">
              {members.map((member) => (
                <li key={member.userId} className="share-member" data-role={member.role}>
                  <span className="share-member-name">{member.username}</span>
                  {member.role === "owner" ? (
                    <span className="share-member-role">Owner</span>
                  ) : isOwner ? (
                    <>
                      <select
                        aria-label={`Role for ${member.username}`}
                        value={member.role}
                        disabled={busy}
                        onChange={(event) =>
                          void changeRole(member, event.target.value as "editor" | "viewer")
                        }
                      >
                        <option value="editor">Editor</option>
                        <option value="viewer">Viewer</option>
                      </select>
                      <button
                        type="button"
                        className="share-remove"
                        aria-label={`Remove ${member.username}`}
                        disabled={busy}
                        onClick={() => void removeMember(member)}
                      >
                        Remove
                      </button>
                    </>
                  ) : (
                    <span className="share-member-role">
                      {member.role === "editor" ? "Editor" : "Viewer"}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="modal-actions">
          {!isOwner && (
            <button type="button" className="share-leave" disabled={busy} onClick={() => void leave()}>
              Leave outline
            </button>
          )}
          <button ref={closeRef} type="button" className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
