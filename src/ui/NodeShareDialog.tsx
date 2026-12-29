import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { buildPublicShareSnapshot, publicShareUrl } from "../publicShare";
import type { OutlineStore } from "../store/outlineStore";
import type { PublicShareInfo, SyncApi } from "../sync/transport";

interface NodeShareDialogProps {
  api: SyncApi;
  store: OutlineStore;
  outlineId: string;
  nodeId: string;
  nodeTitle: string;
  shareBaseUrl: string;
  onClose: () => void;
  onChanged: () => void;
}

export function NodeShareDialog({
  api,
  store,
  outlineId,
  nodeId,
  nodeTitle,
  shareBaseUrl,
  onClose,
  onChanged,
}: NodeShareDialogProps) {
  const [share, setShare] = useState<PublicShareInfo | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const link = share ? publicShareUrl(shareBaseUrl, share.token) : "";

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
      .listPublicShares(outlineId)
      .then((shares) => {
        if (cancelled) return;
        setShare(shares.find((item) => item.nodeId === nodeId) ?? null);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        setShare(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api, nodeId, outlineId]);

  const createLink = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const snapshot = buildPublicShareSnapshot(store, nodeId);
      if (!snapshot) throw new Error("this node no longer exists");
      const payload = new TextEncoder().encode(JSON.stringify(snapshot));
      const result = await api.putPublicShare(outlineId, nodeId, payload);
      setShare(result);
      setCopied(false);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const revokeLink = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.deletePublicShare(outlineId, nodeId);
      setShare(null);
      setCopied(false);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const copyLink = async () => {
    if (!link || busy) return;
    setError(null);
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Clipboard is unavailable — select the link and copy it manually.");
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
      "button:not(:disabled), input:not(:disabled)",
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
        className="modal share-modal node-share-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Share node"
        onKeyDown={onKeyDown}
      >
        <h2>Share “{nodeTitle || "Untitled"}”</h2>
        <p className="hint">
          Anyone with the link can view this node and its children, read-only and without an
          account. Only this node’s subtree is included.
        </p>
        {error && (
          <p className="share-error" role="alert">
            {error}
          </p>
        )}
        {share === undefined ? (
          <p className="hint">Loading public link…</p>
        ) : share ? (
          <>
            <div className="node-share-link-row">
              <label className="sr-only" htmlFor="node-share-link">
                Public link
              </label>
              <input
                id="node-share-link"
                className="share-input"
                aria-label="Public link"
                value={link}
                readOnly
                onFocus={(event) => event.currentTarget.select()}
              />
              <button type="button" className="primary" disabled={busy} onClick={() => void copyLink()}>
                {copied ? "Copied" : "Copy link"}
              </button>
            </div>
            <p className="hint node-share-note">
              The shared snapshot refreshes while this outline is open. Revoke to disable the link.
            </p>
          </>
        ) : (
          <p className="hint node-share-note">No public link yet.</p>
        )}
        <div className="modal-actions node-share-actions">
          {share ? (
            <button
              type="button"
              className="share-remove"
              disabled={busy}
              onClick={() => void revokeLink()}
            >
              Revoke public link
            </button>
          ) : null}
          <button
            ref={closeRef}
            type="button"
            className={share === null ? "share-leave" : share ? "primary" : undefined}
            onClick={onClose}
          >
            Done
          </button>
          {share === null && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void createLink()}
            >
              {busy ? "Creating…" : "Create public link"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
