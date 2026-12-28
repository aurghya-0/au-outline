/** Structured node status stored in CRDT maps; independent axes for future kanban views. */
export type ProgressStatus = "todo" | "doing" | "done";
export type HorizonStatus = "now" | "later";

export const PROGRESS_LABELS: Record<ProgressStatus, string> = {
  todo: "TODO",
  doing: "DOING",
  done: "DONE",
};

export const HORIZON_LABELS: Record<HorizonStatus, string> = {
  now: "NOW",
  later: "LATER",
};

export function parseProgressStatus(value: unknown): ProgressStatus | null {
  return value === "todo" || value === "doing" || value === "done" ? value : null;
}

export function parseHorizonStatus(value: unknown): HorizonStatus | null {
  return value === "now" || value === "later" ? value : null;
}

/** null → TODO → DOING → DONE → null */
export function nextProgressStatus(current: ProgressStatus | null): ProgressStatus | null {
  if (current === null) return "todo";
  if (current === "todo") return "doing";
  if (current === "doing") return "done";
  return null;
}

/** null → NOW → LATER → null */
export function nextHorizonStatus(current: HorizonStatus | null): HorizonStatus | null {
  if (current === null) return "now";
  if (current === "now") return "later";
  return null;
}
