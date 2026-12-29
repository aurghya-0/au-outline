import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { parseCheckboxPrefix } from "../model/checkbox";
import { HORIZON_LABELS, PROGRESS_LABELS } from "../model/status";
import type { HorizonStatus, ProgressStatus } from "../model/status";
import {
  PublicShareNotFoundError,
  fetchPublicShareSnapshot,
} from "../publicShare";
import type { PublicShareSnapshot } from "../publicShare";
import { RichText } from "./RichText";
import { TaskCheckbox } from "./TaskCheckbox";

type LoadState =
  | { status: "loading" }
  | { status: "ready"; snapshot: PublicShareSnapshot }
  | { status: "error"; message: string; notFound: boolean };

function ShareStatus({
  progress,
  horizon,
}: {
  progress: ProgressStatus | null;
  horizon: HorizonStatus | null;
}) {
  if (progress === null && horizon === null) return null;
  return (
    <span className="public-share-status">
      {progress !== null && (
        <span className={`status-chip progress-${progress}`}>{PROGRESS_LABELS[progress]}</span>
      )}
      {horizon !== null && (
        <span className={`status-chip horizon-${horizon}`}>{HORIZON_LABELS[horizon]}</span>
      )}
    </span>
  );
}

function ShareNodeText({ text }: { text: string }) {
  const checkbox = parseCheckboxPrefix(text);
  const body = checkbox ? checkbox.body : text;
  return (
    <div
      className={`row-text public-share-node${checkbox?.checked ? " is-complete" : ""}`}
    >
      {checkbox && (
        <TaskCheckbox
          checked={checkbox.checked}
          readOnly
          label={checkbox.checked ? "Completed task" : "Open task"}
          onToggle={() => {}}
        />
      )}
      <span className="row-text-body public-share-node-text">
        {body ? (
          <RichText
            text={body}
            sourceOffset={checkbox ? checkbox.bodyStart : 0}
          />
        ) : (
          <span className="public-share-empty">Untitled node</span>
        )}
      </span>
    </div>
  );
}

export function PublicSharePage({ token }: { token: string }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    void fetchPublicShareSnapshot(window.location.origin, token).then(
      (snapshot) => {
        if (cancelled) return;
        setState({ status: "ready", snapshot });
        document.title = `${snapshot.outlineTitle || "Shared outline"} — au-outline`;
      },
      (error: unknown) => {
        if (cancelled) return;
        setState({
          status: "error",
          message: error instanceof Error ? error.message : String(error),
          notFound: error instanceof PublicShareNotFoundError,
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [token]);

  if (state.status === "loading") {
    return (
      <main className="public-share-page">
        <header className="public-share-header">
          <span className="public-share-wordmark">au-outline</span>
          <span className="public-share-view-badge">View only</span>
        </header>
        <section className="public-share-state" role="status">
          Loading shared page…
        </section>
      </main>
    );
  }

  if (state.status === "error") {
    return (
      <main className="public-share-page">
        <header className="public-share-header">
          <span className="public-share-wordmark">au-outline</span>
          <span className="public-share-view-badge">View only</span>
        </header>
        <section className="public-share-state" role="alert">
          <h1>{state.notFound ? "This link isn’t available" : "Couldn’t load this page"}</h1>
          <p>
            {state.notFound
              ? "The public link may have been revoked, or the shared outline was deleted."
              : state.message}
          </p>
        </section>
      </main>
    );
  }

  const { snapshot } = state;
  return (
    <main className="public-share-page">
      <header className="public-share-header">
        <span className="public-share-wordmark">au-outline</span>
        <span className="public-share-view-badge">View only</span>
      </header>
      <article className="public-share-sheet" aria-label="Shared outline">
        {snapshot.outlineTitle && (
          <p className="public-share-outline-name">{snapshot.outlineTitle}</p>
        )}
        <header className="public-share-root">
          <ShareNodeText text={snapshot.root.text} />
          <ShareStatus progress={snapshot.root.progress} horizon={snapshot.root.horizon} />
        </header>
        {snapshot.rows.length === 0 ? (
          <p className="public-share-empty-children">No child items.</p>
        ) : (
          <div className="public-share-rows" role="list" aria-label="Shared nodes">
            {snapshot.rows.map((row) => (
              <div
                key={row.id}
                role="listitem"
                className="public-share-row"
                style={{ "--depth": row.depth } as CSSProperties}
              >
                <span className="public-share-bullet" aria-hidden="true" />
                <ShareNodeText text={row.text} />
                <ShareStatus progress={row.progress} horizon={row.horizon} />
              </div>
            ))}
          </div>
        )}
      </article>
      <footer className="public-share-footer">
        <span>Shared read-only from au-outline</span>
        <a href="/">Open au-outline</a>
      </footer>
    </main>
  );
}
