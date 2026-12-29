import { useCallback, useSyncExternalStore } from "react";
import { HORIZON_LABELS, PROGRESS_LABELS } from "../model/status";
import type { NodeId } from "../model/types";
import type { OutlineStore } from "../store/outlineStore";

interface RowStatusControlsProps {
  store: OutlineStore;
  id: NodeId;
  readOnly?: boolean;
}

/** Two independent click cycles: progress (TODO→DOING→DONE→unset) and horizon (NOW→LATER→unset). */
export function RowStatusControls({ store, id, readOnly = false }: RowStatusControlsProps) {
  const subscribe = useCallback((cb: () => void) => store.subscribeNode(id, cb), [store, id]);
  const progress = useSyncExternalStore(subscribe, () => store.progressOf(id));
  const horizon = useSyncExternalStore(subscribe, () => store.horizonOf(id));
  const progressText = progress ? PROGRESS_LABELS[progress] : "TODO";
  const horizonText = horizon ? HORIZON_LABELS[horizon] : "NOW";
  const nextProgress =
    progress === null ? "TODO" : progress === "todo" ? "DOING" : progress === "doing" ? "DONE" : "unset";
  const nextHorizon = horizon === null ? "NOW" : horizon === "now" ? "LATER" : "unset";
  const hasValue = progress !== null || horizon !== null;

  return (
    <div className={`row-status${hasValue ? " has-value" : ""}`} aria-label="Row status">
      <button
        type="button"
        className={`status-chip progress-${progress ?? "unset"}`}
        data-testid="progress-chip"
        data-status={progress ?? "none"}
        disabled={readOnly}
        aria-label={`Progress: ${progress ?? "unset"}. Click for ${nextProgress}`}
        title={`Progress: ${progress ?? "unset"} → ${nextProgress}`}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={(e) => {
          e.stopPropagation();
          store.cycleProgress(id);
        }}
      >
        {progressText}
      </button>
      <button
        type="button"
        className={`status-chip horizon-${horizon ?? "unset"}`}
        data-testid="horizon-chip"
        data-status={horizon ?? "none"}
        disabled={readOnly}
        aria-label={`Horizon: ${horizon ?? "unset"}. Click for ${nextHorizon}`}
        title={`Horizon: ${horizon ?? "unset"} → ${nextHorizon}`}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={(e) => {
          e.stopPropagation();
          store.cycleHorizon(id);
        }}
      >
        {horizonText}
      </button>
    </div>
  );
}
