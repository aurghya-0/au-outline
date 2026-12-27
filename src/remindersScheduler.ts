import type { TokenizeOptions } from "./model/highlight";
import type { NodeId } from "./model/types";
import { nextOccurrence, occurrenceAt, parseReminders } from "./model/reminders";
import type { Reminder } from "./model/reminders";

export interface ReminderEntry {
  id: NodeId;
  text: string;
}

export interface ScheduledReminder extends Reminder {
  nodeId: NodeId;
  nodeText: string;
}

export interface DueReminder {
  key: string;
  reminder: ScheduledReminder;
  due: Date;
  index: number;
}

export function collectScheduledReminders(
  entries: Iterable<ReminderEntry>,
  now: Date,
  options: TokenizeOptions = {},
): ScheduledReminder[] {
  const out: ScheduledReminder[] = [];
  for (const entry of entries) {
    if (!entry.text.includes("!")) continue;
    for (const reminder of parseReminders(entry.text, now, options)) {
      out.push({ ...reminder, nodeId: entry.id, nodeText: entry.text });
    }
  }
  return out;
}

function latestOccurrenceAtOrBefore(
  reminder: Reminder,
  from: Date,
): { date: Date; index: number } | null {
  if (reminder.recurrence === null) {
    return reminder.due.getTime() <= from.getTime()
      ? { date: reminder.due, index: 0 }
      : null;
  }
  const stepMs = (reminder.recurrence === "weekly" ? 7 : 1) * 86_400_000;
  let index = Math.max(0, Math.floor((from.getTime() - reminder.due.getTime()) / stepMs) + 1);
  if (reminder.count !== null) index = Math.min(index, reminder.count - 1);
  for (let guard = 0; guard < 40 && index >= 0; guard++, index--) {
    const date = occurrenceAt(reminder, index);
    if (!date) continue;
    if (date.getTime() <= from.getTime()) return { date, index };
  }
  return null;
}

/** A reminder due within [now - graceMs, now] that has not fired yet. */
export function findDueReminder(
  reminders: readonly ScheduledReminder[],
  now: Date,
  fired: ReadonlySet<string>,
  graceMs = 60_000,
): DueReminder | null {
  const earliest = now.getTime() - graceMs;
  let best: DueReminder | null = null;
  for (const reminder of reminders) {
    const latest = latestOccurrenceAtOrBefore(reminder, now);
    if (!latest) continue;
    const dueMs = latest.date.getTime();
    if (dueMs < earliest) continue;
    const key = `${reminder.nodeId}:${reminder.start}:${latest.index}`;
    if (fired.has(key)) continue;
    if (!best || dueMs > best.due.getTime()) {
      best = { key, reminder, due: latest.date, index: latest.index };
    }
  }
  return best;
}

/** Earliest upcoming occurrence strictly after `now`, for scheduling the next scan. */
export function nextReminderDue(
  reminders: readonly ScheduledReminder[],
  now: Date,
): Date | null {
  const after = new Date(now.getTime() + 1);
  let best: Date | null = null;
  for (const reminder of reminders) {
    const next = nextOccurrence(reminder, after);
    if (!next) continue;
    if (!best || next.date.getTime() < best.getTime()) best = next.date;
  }
  return best;
}
