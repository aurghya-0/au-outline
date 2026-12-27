import { getDateNameTables } from "./dateNames";
import type { DateNameTables } from "./dateNames";
import { tokenize } from "./highlight";
import type { TokenizeOptions, TokenSpan } from "./highlight";

export type Recurrence = "daily" | "weekly";

export interface Reminder {
  /** Span of the highlightable reminder token (`!tomorrow 9am`), excluding recurrence words. */
  start: number;
  end: number;
  text: string;
  body: string;
  /** First calendar occurrence (may already be in the past). */
  due: Date;
  recurrence: Recurrence | null;
  /** Finite occurrence count (`xN`), or null for open-ended recurrence. */
  count: number | null;
  /** End offset of a recurrence suffix if present. */
  recurrenceEnd: number;
}

export interface ResolvedDateTime {
  hasDate: boolean;
  hasTime: boolean;
  date: Date | null;
  time: { hour: number; minute: number } | null;
}

export interface ReminderOccurrence {
  date: Date;
  index: number;
}

const RELATIVE_RE = /^(today|tomorrow|yesterday)\b/i;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})\b/;
const RECURRENCE_RE = /^[ \t]+(daily|weekly|every[ \t]+day|every[ \t]+week)(?:[ \t]+x(\d+))?(?=$|[ \t.,;!?])/i;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

function addLocalDays(date: Date, days: number): Date {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + days,
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
    date.getMilliseconds(),
  );
}

function withTime(date: Date, hour: number, minute: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute, 0, 0);
}

function wordBoundary(text: string, end: number): boolean {
  return end >= text.length || !/[\p{L}\p{N}_]/u.test(text[end]!);
}

interface DatePrefix {
  date: Date;
  end: number;
}

function parseDatePrefix(input: string, now: Date, tables: DateNameTables): DatePrefix | null {
  const relative = RELATIVE_RE.exec(input);
  if (relative && wordBoundary(input, relative[0].length)) {
    const base = startOfDay(now);
    const delta =
      relative[1]!.toLowerCase() === "tomorrow" ? 1 : relative[1]!.toLowerCase() === "yesterday" ? -1 : 0;
    return { date: addLocalDays(base, delta), end: relative[0].length };
  }

  const iso = ISO_RE.exec(input);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)) {
      return { date: new Date(year, month - 1, day, 0, 0, 0, 0), end: iso[0].length };
    }
  }

  tables.weekdayRe.lastIndex = 0;
  const weekday = tables.weekdayRe.exec(input);
  if (weekday && wordBoundary(input, weekday[0].length)) {
    const target = tables.weekdays[weekday[0].toLowerCase()];
    if (target !== undefined) {
      const base = startOfDay(now);
      const delta = (target - base.getDay() + 7) % 7;
      return { date: addLocalDays(base, delta), end: weekday[0].length };
    }
  }

  tables.monthDayRe.lastIndex = 0;
  const monthDay = tables.monthDayRe.exec(input);
  if (monthDay && wordBoundary(input, monthDay[0].length)) {
    const month = tables.months[monthDay[1]!.toLowerCase()];
    const day = Number(monthDay[2]);
    if (month !== undefined && day >= 1 && day <= 31) {
      const base = startOfDay(now);
      let year = base.getFullYear();
      for (let tries = 0; tries < 8; tries++, year++) {
        if (day > daysInMonth(year, month)) continue;
        const candidate = new Date(year, month - 1, day, 0, 0, 0, 0);
        if (candidate.getTime() < base.getTime()) continue;
        return { date: candidate, end: monthDay[0].length };
      }
    }
  }

  tables.dayMonthRe.lastIndex = 0;
  const dayMonth = tables.dayMonthRe.exec(input);
  if (dayMonth && wordBoundary(input, dayMonth[0].length)) {
    const day = Number(dayMonth[1]);
    const month = tables.months[dayMonth[2]!.toLowerCase()];
    if (month !== undefined && day >= 1 && day <= 31) {
      const base = startOfDay(now);
      let year = base.getFullYear();
      for (let tries = 0; tries < 8; tries++, year++) {
        if (day > daysInMonth(year, month)) continue;
        const candidate = new Date(year, month - 1, day, 0, 0, 0, 0);
        if (candidate.getTime() < base.getTime()) continue;
        return { date: candidate, end: dayMonth[0].length };
      }
    }
  }
  return null;
}

interface TimePrefix {
  hour: number;
  minute: number;
  end: number;
}

function parseSingleTime(input: string, pos: number): TimePrefix | null {
  const rest = input.slice(pos);
  const t12 = /^(\d{1,2})(?::(\d{2}))?(am|pm)(?=$|[^\p{L}\p{N}_:])/iu.exec(rest);
  if (t12) {
    let hour = Number(t12[1]);
    const minute = t12[2] === undefined ? 0 : Number(t12[2]);
    if (hour >= 1 && hour <= 12 && minute >= 0 && minute <= 59) {
      const pm = t12[3]!.toLowerCase() === "pm";
      if (hour === 12) hour = pm ? 12 : 0;
      else if (pm) hour += 12;
      return { hour, minute, end: pos + t12[0].length };
    }
  }
  const t24 = /^(\d{1,2}):(\d{2})(?=$|[^\p{L}\p{N}_:])/u.exec(rest);
  if (t24) {
    const hour = Number(t24[1]);
    const minute = Number(t24[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return { hour, minute, end: pos + t24[0].length };
    }
  }
  return null;
}

function parseTimePrefix(input: string, pos: number): TimePrefix | null {
  const first = parseSingleTime(input, pos);
  if (!first) return null;
  let end = first.end;
  const sep = /^[ \t]*-[ \t]*/.exec(input.slice(end));
  if (sep) {
    const secondStart = end + sep[0].length;
    const second = parseSingleTime(input, secondStart);
    if (second) end = second.end;
  }
  return { ...first, end };
}

function skipSpaces(input: string, pos: number): number {
  let i = pos;
  while (i < input.length && (input[i] === " " || input[i] === "\t")) i++;
  return i;
}

/**
 * Resolve a single highlight token (date, time, reminder, or the text inside a
 * click-to-edit dialog) to local date/time parts. `!` is ignored if present.
 */
export function resolveDateTimeText(
  raw: string,
  now: Date,
  options: TokenizeOptions = {},
): ResolvedDateTime {
  const text = raw.startsWith("!") ? raw.slice(1) : raw;
  const tables = getDateNameTables(options.locale);
  const datePart = parseDatePrefix(text, now, tables);
  if (datePart) {
    const after = skipSpaces(text, datePart.end);
    const timePart = after < text.length ? parseTimePrefix(text, after) : null;
    return {
      hasDate: true,
      hasTime: timePart !== null,
      date: datePart.date,
      time: timePart ? { hour: timePart.hour, minute: timePart.minute } : null,
    };
  }
  const timePart = parseTimePrefix(text, 0);
  if (timePart) {
    const after = skipSpaces(text, timePart.end);
    const dateAfter = after < text.length ? parseDatePrefix(text.slice(after), now, tables) : null;
    return {
      hasDate: dateAfter !== null,
      hasTime: true,
      date: dateAfter?.date ?? null,
      time: { hour: timePart.hour, minute: timePart.minute },
    };
  }
  return { hasDate: false, hasTime: false, date: null, time: null };
}

function dueFromParts(parts: ResolvedDateTime, now: Date): Date | null {
  if (parts.hasDate && parts.date) {
    if (parts.time) return withTime(parts.date, parts.time.hour, parts.time.minute);
    return withTime(parts.date, 9, 0);
  }
  if (parts.hasTime && parts.time) {
    const candidate = withTime(now, parts.time.hour, parts.time.minute);
    // Time-only reminders already passed today roll to tomorrow.
    return candidate.getTime() <= now.getTime() ? addLocalDays(candidate, 1) : candidate;
  }
  return null;
}

function parseRecurrence(
  text: string,
  afterEnd: number,
): { recurrence: Recurrence; count: number | null; end: number } | null {
  const match = RECURRENCE_RE.exec(text.slice(afterEnd));
  if (!match) return null;
  const word = match[1]!.toLowerCase();
  const recurrence: Recurrence =
    word === "weekly" || word.startsWith("every week") ? "weekly" : "daily";
  let count: number | null = null;
  if (match[2] !== undefined) {
    const n = Number(match[2]);
    if (!Number.isInteger(n) || n <= 0) return null;
    count = n;
  }
  return { recurrence, count, end: afterEnd + match[0].length };
}

export function parseReminderSpan(
  text: string,
  span: TokenSpan,
  now: Date,
  options: TokenizeOptions = {},
): Reminder | null {
  if (span.kind !== "reminder") return null;
  const tokenText = text.slice(span.start, span.end);
  const body = tokenText.slice(1);
  const parts = resolveDateTimeText(tokenText, now, options);
  const due = dueFromParts(parts, now);
  if (!due) return null;
  const rec = parseRecurrence(text, span.end);
  return {
    start: span.start,
    end: span.end,
    text: tokenText,
    body,
    due,
    recurrence: rec?.recurrence ?? null,
    count: rec?.count ?? null,
    recurrenceEnd: rec?.end ?? span.end,
  };
}

export function parseReminders(
  text: string,
  now: Date,
  options: TokenizeOptions = {},
): Reminder[] {
  if (!text.includes("!")) return [];
  const spans = tokenize(text, options);
  const out: Reminder[] = [];
  for (const span of spans) {
    if (span.kind !== "reminder") continue;
    const reminder = parseReminderSpan(text, span, now, options);
    if (reminder) out.push(reminder);
  }
  return out;
}

export function occurrenceAt(reminder: Reminder, index: number): Date | null {
  if (index < 0) return null;
  if (reminder.recurrence === null) return index === 0 ? reminder.due : null;
  if (reminder.count !== null && index >= reminder.count) return null;
  const step = reminder.recurrence === "weekly" ? 7 : 1;
  return addLocalDays(reminder.due, index * step);
}

/** Next occurrence at or after `from`, or null when finished/past (non-recurring). */
export function nextOccurrence(reminder: Reminder, from: Date): ReminderOccurrence | null {
  if (reminder.recurrence === null) {
    return reminder.due.getTime() >= from.getTime() ? { date: reminder.due, index: 0 } : null;
  }
  const stepMs = (reminder.recurrence === "weekly" ? 7 : 1) * 86_400_000;
  let index = Math.max(0, Math.floor((from.getTime() - reminder.due.getTime()) / stepMs) - 2);
  for (let guard = 0; guard < 20; guard++) {
    const date = occurrenceAt(reminder, index);
    if (date === null) return null;
    if (date.getTime() >= from.getTime()) return { date, index };
    index++;
  }
  return null;
}

/** True when a one-off reminder is overdue (recurring reminders always surface next). */
export function isOverdue(reminder: Reminder, now: Date): boolean {
  return reminder.recurrence === null && reminder.due.getTime() < now.getTime();
}

export function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}
