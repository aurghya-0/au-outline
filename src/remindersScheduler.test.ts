import { describe, expect, it } from "vitest";
import {
  collectScheduledReminders,
  findDueReminder,
  nextReminderDue,
} from "./remindersScheduler";

const NOW = new Date(2026, 11, 27, 10, 0, 0);

describe("reminder scheduler helpers", () => {
  it("collects reminders from entries and ignores rows without reminders", () => {
    const reminders = collectScheduledReminders(
      [
        { id: "a", text: "Call mom !tomorrow 9am" },
        { id: "b", text: "No reminder here" },
        { id: "c", text: "Standup !today 10:00 daily x3" },
      ],
      NOW,
      { locale: "en-US" },
    );
    expect(reminders.map((r) => [r.nodeId, r.text, r.recurrence, r.count])).toEqual([
      ["a", "!tomorrow 9am", null, null],
      ["c", "!today 10:00", "daily", 3],
    ]);
  });

  it("finds a due occurrence once within the grace window", () => {
    const reminders = collectScheduledReminders(
      [
        { id: "a", text: "Standup !2026-12-27 10:00 daily" },
        { id: "b", text: "Tomorrow !2026-12-28 09:00" },
      ],
      NOW,
      { locale: "en-US" },
    );
    expect(findDueReminder(reminders, new Date(2026, 11, 27, 9, 59, 58), new Set())).toBeNull();
    const dueAt = new Date(2026, 11, 27, 10, 0, 5);
    const fired = new Set<string>();
    const due = findDueReminder(reminders, dueAt, fired)!;
    expect(due.reminder.nodeId).toBe("a");
    expect(due.index).toBe(0);
    fired.add(due.key);
    expect(findDueReminder(reminders, new Date(2026, 11, 27, 10, 0, 10), fired)).toBeNull();
    expect(findDueReminder(reminders, new Date(2026, 11, 27, 10, 2, 0), new Set())).toBeNull();
    // An overdue one-off reminder fires during the grace window once, not later.
    const oneOff = collectScheduledReminders(
      [{ id: "x", text: "Late !2026-12-27 09:59" }],
      NOW,
      { locale: "en-US" },
    );
    expect(findDueReminder(oneOff, NOW, new Set())).not.toBeNull();
    expect(findDueReminder(oneOff, new Date(2026, 11, 27, 10, 5), new Set())).toBeNull();
  });

  it("computes the next scan time and respects finite recurrence", () => {
    const reminders = collectScheduledReminders(
      [
        { id: "a", text: "Standup !2026-12-27 10:00 daily x2" },
        { id: "b", text: "Later !2026-12-28 09:00" },
      ],
      NOW,
      { locale: "en-US" },
    );
    expect(nextReminderDue(reminders, NOW)?.getTime()).toBe(new Date(2026, 11, 28, 9, 0).getTime());
    const afterFirst = new Date(2026, 11, 27, 10, 0, 5);
    expect(nextReminderDue(reminders, afterFirst)?.getTime()).toBe(
      new Date(2026, 11, 28, 9, 0).getTime(),
    );
    const afterSecond = new Date(2026, 11, 28, 10, 0);
    expect(nextReminderDue(reminders, afterSecond)).toBeNull();
  });
});
