import { describe, expect, it } from "vitest";
import {
  isOverdue,
  nextOccurrence,
  occurrenceAt,
  parseReminders,
  resolveDateTimeText,
  sameLocalDay,
} from "./reminders";

const NOW = new Date(2026, 11, 27, 10, 0, 0); // Sun Dec 27 2026 10:00 local

function dates(reminders: ReturnType<typeof parseReminders>): string[] {
  return reminders.map(
    (r) =>
      `${r.due.getFullYear()}-${String(r.due.getMonth() + 1).padStart(2, "0")}-${String(r.due.getDate()).padStart(2, "0")} ${String(r.due.getHours()).padStart(2, "0")}:${String(r.due.getMinutes()).padStart(2, "0")}`,
  );
}

describe("reminder resolution and recurrence", () => {
  it("resolves relative, ISO, weekday and month dates with default 9am", () => {
    expect(dates(parseReminders("!tomorrow", NOW))).toEqual(["2026-12-28 09:00"]);
    expect(dates(parseReminders("!today 14:30", NOW))).toEqual(["2026-12-27 14:30"]);
    expect(dates(parseReminders("!2027-01-05 8am", NOW))).toEqual(["2027-01-05 08:00"]);
    expect(dates(parseReminders("!Monday 9am", NOW))).toEqual(["2026-12-28 09:00"]);
    expect(dates(parseReminders("!Dec 27 9am", NOW))).toEqual(["2026-12-27 09:00"]);
    expect(dates(parseReminders("!27 Dec 18:00", NOW))).toEqual(["2026-12-27 18:00"]);
    // A month/day already past this year rolls forward.
    expect(dates(parseReminders("!Jan 2", NOW))).toEqual(["2027-01-02 09:00"]);
    expect(dates(parseReminders("!2025-02-29", NOW))).toEqual([]);
    expect(dates(parseReminders("!tomorrow 9am 10am", NOW))).toEqual(["2026-12-28 09:00"]);
  });

  it("resolves times, ranges and time-only rollover", () => {
    expect(dates(parseReminders("!9am", NOW))).toEqual(["2026-12-28 09:00"]);
    expect(dates(parseReminders("!14:00-15:30", NOW))).toEqual(["2026-12-27 14:00"]);
    expect(dates(parseReminders("!8am tomorrow", NOW))).toEqual(["2026-12-28 08:00"]);
    expect(dates(parseReminders("!12am", NOW))).toEqual(["2026-12-28 00:00"]);
    expect(dates(parseReminders("!12pm", NOW))).toEqual(["2026-12-27 12:00"]);
  });

  it("parses recurrence and finite counts from the suffix", () => {
    const daily = parseReminders("!Dec 27 9am daily", NOW)[0]!;
    expect(daily.recurrence).toBe("daily");
    expect(daily.count).toBeNull();
    expect(daily.text).toBe("!Dec 27 9am");
    expect(occurrenceAt(daily, 0)!.getDate()).toBe(27);
    expect(occurrenceAt(daily, 2)!.getDate()).toBe(29);
    expect(occurrenceAt(daily, 100)!.getMonth()).toBe(3);

    const weekly = parseReminders("!Dec 27 9am weekly x3", NOW)[0]!;
    expect(weekly.recurrence).toBe("weekly");
    expect(weekly.count).toBe(3);
    expect(occurrenceAt(weekly, 2)!.getDate()).toBe(10);
    expect(occurrenceAt(weekly, 3)).toBeNull();
    expect(parseReminders("!Dec 27 9am every week x2", NOW)[0]!.recurrence).toBe("weekly");
    expect(parseReminders("!Dec 27 9am every day", NOW)[0]!.recurrence).toBe("daily");
    expect(parseReminders("!Dec 27 9am daily x0", NOW)[0]!.recurrence).toBeNull();
  });

  it("finds next occurrences from a now instant", () => {
    const daily = parseReminders("!Dec 27 9am daily", NOW)[0]!;
    // 9am already passed on the 27th at 10:00 → next is the 28th.
    const next = nextOccurrence(daily, NOW)!;
    expect(next.index).toBe(1);
    expect(sameLocalDay(next.date, new Date(2026, 11, 28))).toBe(true);
    expect(next.date.getHours()).toBe(9);

    const weekly = parseReminders("!Dec 27 9am weekly x2", NOW)[0]!;
    expect(nextOccurrence(weekly, NOW)!.index).toBe(1);
    expect(nextOccurrence(weekly, new Date(2027, 0, 10, 10))).toBeNull();

    const once = parseReminders("!Dec 27 9am", NOW)[0]!;
    expect(nextOccurrence(once, NOW)).toBeNull();
    expect(isOverdue(once, NOW)).toBe(true);
    expect(isOverdue(daily, NOW)).toBe(false);
    expect(nextOccurrence(parseReminders("!tomorrow 9am", NOW)[0]!, NOW)).not.toBeNull();
  });

  it("resolves tokens for the date/time editor and locale-aware names", () => {
    expect(resolveDateTimeText("tomorrow 9am", NOW)).toMatchObject({
      hasDate: true,
      hasTime: true,
      time: { hour: 9, minute: 0 },
    });
    expect(resolveDateTimeText("!2026-12-28", NOW)).toMatchObject({
      hasDate: true,
      hasTime: false,
      time: null,
    });
    expect(resolveDateTimeText("14:30", NOW)).toMatchObject({
      hasDate: false,
      hasTime: true,
      date: null,
    });
    // Localized month/weekday names highlight and resolve with the locale option.
    const fr = parseReminders("!27 décembre 9h", NOW, { locale: "fr-FR" });
    expect(dates(fr)).toEqual(["2026-12-27 09:00"]); // 9h is not a supported time token
    const de = parseReminders("!Dezember 28 9am", NOW, { locale: "de-DE" });
    expect(dates(de)).toEqual(["2026-12-28 09:00"]);
  });
});
