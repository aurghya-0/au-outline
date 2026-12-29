import { encodeMention } from "../model/mentions";
import { findMentions } from "../model/mentionText";
import type { OutlineStorage } from "../persistence";
import type { OutlineStore } from "../store/outlineStore";

export type MentionQueueAction = "rename" | "delete";
export type MentionQueueStatus = "pending" | "blocked" | "failed";

export interface MentionQueueItem {
  personId: string;
  outlineId: string;
  outlineTitle: string;
  action: MentionQueueAction;
  targetName: string;
  fromName: string;
  opId: string;
  status: MentionQueueStatus;
  error?: string;
  attempts: number;
  updatedAt: number;
}

export function mentionQueueKey(personId: string, outlineId: string): string {
  return `${personId}:${outlineId}`;
}

function parseItem(raw: unknown): MentionQueueItem | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const item = raw as Partial<MentionQueueItem>;
  if (
    typeof item.personId !== "string" ||
    typeof item.outlineId !== "string" ||
    typeof item.outlineTitle !== "string" ||
    (item.action !== "rename" && item.action !== "delete") ||
    typeof item.targetName !== "string" ||
    typeof item.fromName !== "string" ||
    typeof item.opId !== "string" ||
    (item.status !== "pending" && item.status !== "blocked" && item.status !== "failed") ||
    typeof item.attempts !== "number" ||
    typeof item.updatedAt !== "number"
  ) {
    return null;
  }
  const out: MentionQueueItem = {
    personId: item.personId,
    outlineId: item.outlineId,
    outlineTitle: item.outlineTitle,
    action: item.action,
    targetName: item.targetName,
    fromName: item.fromName,
    opId: item.opId,
    status: item.status,
    attempts: Math.max(0, Math.floor(item.attempts)),
    updatedAt: item.updatedAt,
  };
  if (typeof item.error === "string") out.error = item.error;
  return out;
}

export async function readMentionQueue(
  storage: OutlineStorage,
  queueId: string,
): Promise<MentionQueueItem[]> {
  if (!storage.readHistory) return [];
  const raw = await storage.readHistory(queueId).catch(() => null);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: MentionQueueItem[] = [];
    for (const item of parsed) {
      const valid = parseItem(item);
      if (valid) out.push(valid);
    }
    return out;
  } catch {
    return [];
  }
}

export async function writeMentionQueue(
  storage: OutlineStorage,
  queueId: string,
  items: readonly MentionQueueItem[],
): Promise<void> {
  if (!storage.writeHistory) return;
  await storage.writeHistory(queueId, JSON.stringify(items));
}

/** Apply the rename/delete conversion using minimal Loro text splices per occurrence. */
export function applyMentionTask(store: OutlineStore, item: MentionQueueItem): boolean {
  const rows = store.allRows();
  let changed = false;
  let runs: Array<{ rowId: string; start: number; end: number; replacement: string }> = [];
  for (const row of rows) {
    const text = store.getText(row.id);
    if (!text.includes("@[")) continue;
    const occurrences = findMentions(text);
    if (occurrences.length === 0) continue;
    for (const occurrence of occurrences) {
      if (occurrence.personId !== item.personId) continue;
      const replacement =
        item.action === "rename"
          ? encodeMention(item.personId, item.targetName)
          : `@${item.targetName}`;
      if (item.action === "rename" && occurrence.fallbackName === item.targetName) continue;
      const current = text.slice(occurrence.start, occurrence.end);
      if (current === replacement) continue;
      runs.push({ rowId: row.id, start: occurrence.start, end: occurrence.end, replacement });
    }
  }
  if (runs.length === 0) return false;
  store.transaction(() => {
    // Work bottom-up within each row; editText diffs minimally and preserves unrelated text.
    runs = runs.sort((a, b) => a.rowId.localeCompare(b.rowId) || b.start - a.start);
    for (const run of runs) {
      if (!store.state.isLive(run.rowId)) continue;
      if (store.editText(run.rowId, run.start, run.end - run.start, run.replacement)) {
        changed = true;
      }
    }
  });
  return changed;
}
