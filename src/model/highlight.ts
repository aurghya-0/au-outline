/**
 * Inline semantic highlighting: pure, presentational token detection over row text.
 * No state is stored in the outline doc; the renderer maps spans to CSS classes.
 */

export type HighlightKind = "status" | "date" | "time" | "reminder";
export type StatusValue = "todo" | "doing" | "done";

export interface TokenSpan {
  start: number;
  end: number;
  kind: HighlightKind;
  /** CSS classes: tok-date, tok-time, tok-reminder, or tok-status tok-todo/doing/done. */
  className: string;
}

const RELATIVE_DATES: Record<string, true> = {
  today: true,
  tomorrow: true,
  yesterday: true,
};

const WEEKDAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
] as const;

const MONTHS: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function alternation(names: readonly string[]): string {
  return [...new Set(names)].sort((a, b) => b.length - a.length).join("|");
}

const WEEKDAY_RE = new RegExp(`(?:${alternation(WEEKDAYS)})`, "iy");
const MONTH_ALT = alternation(Object.keys(MONTHS));
const MONTH_DAY_RE = new RegExp(`((?:${MONTH_ALT}))[ \\t]+(\\d{1,2})`, "iy");
const DAY_MONTH_RE = new RegExp(`(\\d{1,2})[ \\t]+((?:${MONTH_ALT}))`, "iy");
const RELATIVE_RE = /(?:today|tomorrow|yesterday)/iy;
const ISO_DATE_RE = /(\d{4})-(\d{2})-(\d{2})/y;
const HASH_STATUS_RE = /#(todo|doing|done)/iy;
const START_STATUS_RE = /(todo|doing|done)/iy;
const TIME12_RE = /(\d{1,2})(?::(\d{2}))?(am|pm)/iy;
const TIME24_RE = /(\d{1,2}):(\d{2})/y;
const RANGE_SEP_RE = /[ \t]*-[ \t]*/y;
const SPACE_RE = /[ \t]+/y;

const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && WORD_CHAR_RE.test(ch);
}

function hasLeftBoundary(text: string, pos: number): boolean {
  return pos === 0 || !isWordChar(text[pos - 1]);
}

function hasRightBoundary(text: string, end: number): boolean {
  return end >= text.length || !isWordChar(text[end]);
}

function validMonthDay(month: number, day: number, leapYear = true): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const max = month === 2 && leapYear ? 29 : MONTH_DAYS[month - 1]!;
  return day <= max;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function makeSpan(
  start: number,
  end: number,
  kind: HighlightKind,
  status?: StatusValue,
): TokenSpan {
  return {
    start,
    end,
    kind,
    className: kind === "status" ? `tok-status tok-${status!}` : `tok-${kind}`,
  };
}

function excludedRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const re of [URL_RE, EMAIL_RE]) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      ranges.push([match.index, match.index + match[0].length]);
      if (match[0].length === 0) re.lastIndex++;
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  return ranges;
}

function inExcluded(ranges: ReadonlyArray<[number, number]>, start: number, end: number): boolean {
  for (const [a, b] of ranges) {
    if (a < end && start < b) return true;
  }
  return false;
}

interface EndMatch {
  end: number;
}

function matchDateAt(text: string, pos: number): EndMatch | null {
  if (!hasLeftBoundary(text, pos)) return null;
  let best: number | null = null;
  const take = (end: number, valid: boolean): void => {
    if (!valid || end <= pos || !hasRightBoundary(text, end)) return;
    if (best === null || end > best) best = end;
  };

  RELATIVE_RE.lastIndex = pos;
  const rel = RELATIVE_RE.exec(text);
  if (rel) take(pos + rel[0].length, RELATIVE_DATES[rel[0].toLowerCase()] === true);

  WEEKDAY_RE.lastIndex = pos;
  const weekday = WEEKDAY_RE.exec(text);
  if (weekday) take(pos + weekday[0].length, true);

  ISO_DATE_RE.lastIndex = pos;
  const iso = ISO_DATE_RE.exec(text);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    take(pos + iso[0].length, validMonthDay(month, day, isLeapYear(year)));
  }

  MONTH_DAY_RE.lastIndex = pos;
  const monthDay = MONTH_DAY_RE.exec(text);
  if (monthDay) {
    const month = MONTHS[monthDay[1]!.toLowerCase()];
    take(pos + monthDay[0].length, month !== undefined && validMonthDay(month, Number(monthDay[2])));
  }

  DAY_MONTH_RE.lastIndex = pos;
  const dayMonth = DAY_MONTH_RE.exec(text);
  if (dayMonth) {
    const month = MONTHS[dayMonth[2]!.toLowerCase()];
    take(pos + dayMonth[0].length, month !== undefined && validMonthDay(month, Number(dayMonth[1])));
  }

  return best === null ? null : { end: best };
}

function readTimeTokenAt(text: string, pos: number): number | null {
  TIME12_RE.lastIndex = pos;
  const t12 = TIME12_RE.exec(text);
  if (t12) {
    const hour = Number(t12[1]);
    const minute = t12[2] === undefined ? 0 : Number(t12[2]);
    if (hour >= 1 && hour <= 12 && minute >= 0 && minute <= 59) return pos + t12[0].length;
  }
  TIME24_RE.lastIndex = pos;
  const t24 = TIME24_RE.exec(text);
  if (t24) {
    const hour = Number(t24[1]);
    const minute = Number(t24[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) return pos + t24[0].length;
  }
  return null;
}

function timeRightBoundary(text: string, end: number): boolean {
  return hasRightBoundary(text, end) && text[end] !== ":";
}

function matchTimeAt(text: string, pos: number): EndMatch | null {
  if (!hasLeftBoundary(text, pos) || text[pos - 1] === ":") return null;
  const firstEnd = readTimeTokenAt(text, pos);
  if (firstEnd === null) return null;
  let best: number | null = null;

  RANGE_SEP_RE.lastIndex = firstEnd;
  const sep = RANGE_SEP_RE.exec(text);
  if (sep) {
    const secondStart = firstEnd + sep[0].length;
    const secondEnd = readTimeTokenAt(text, secondStart);
    if (secondEnd !== null && timeRightBoundary(text, secondEnd)) best = secondEnd;
  }
  if (timeRightBoundary(text, firstEnd) && (best === null || firstEnd > best)) {
    best = firstEnd;
  }
  return best === null ? null : { end: best };
}

function matchReminderAt(text: string, pos: number): EndMatch | null {
  if (text[pos] !== "!") return null;
  const tokenStart = pos + 1;
  if (tokenStart >= text.length) return null;
  const date = matchDateAt(text, tokenStart);
  const time = date === null ? matchTimeAt(text, tokenStart) : null;
  const first = date ?? time;
  if (first === null) return null;

  let end = first.end;
  SPACE_RE.lastIndex = end;
  const space = SPACE_RE.exec(text);
  if (space) {
    const secondStart = end + space[0].length;
    const second = date !== null ? matchTimeAt(text, secondStart) : matchDateAt(text, secondStart);
    if (second !== null) end = second.end;
  }
  return { end };
}

interface Candidate {
  end: number;
  kind: HighlightKind;
  status?: StatusValue;
}

export function tokenize(text: string): TokenSpan[] {
  if (text.length === 0) return [];
  const excluded = excludedRanges(text);
  const spans: TokenSpan[] = [];
  let leadingEnd = 0;
  while (leadingEnd < text.length && (text[leadingEnd] === " " || text[leadingEnd] === "\t")) {
    leadingEnd++;
  }
  let i = 0;
  let exIndex = 0;
  while (i < text.length) {
    while (exIndex < excluded.length && excluded[exIndex]![1] <= i) exIndex++;
    const excludedRange =
      exIndex < excluded.length && excluded[exIndex]![0] <= i ? excluded[exIndex] : undefined;
    if (excludedRange) {
      i = excludedRange[1];
      continue;
    }
    const ch = text[i]!;
    const candidates: Candidate[] = [];

    if (ch === "!") {
      if (hasLeftBoundary(text, i)) {
        const reminder = matchReminderAt(text, i);
        if (reminder) candidates.push({ end: reminder.end, kind: "reminder" });
      }
    } else if (ch === "#") {
      if (text[i - 1] !== "#" && hasLeftBoundary(text, i)) {
        HASH_STATUS_RE.lastIndex = i;
        const m = HASH_STATUS_RE.exec(text);
        if (m && hasRightBoundary(text, i + m[0].length)) {
          candidates.push({
            end: i + m[0].length,
            kind: "status",
            status: m[1]!.toLowerCase() as StatusValue,
          });
        }
      }
    } else if (i === leadingEnd) {
      START_STATUS_RE.lastIndex = i;
      const m = START_STATUS_RE.exec(text);
      if (m && hasRightBoundary(text, i + m[0].length)) {
        candidates.push({
          end: i + m[0].length,
          kind: "status",
          status: m[1]!.toLowerCase() as StatusValue,
        });
      }
    }

    if (ch !== "!" && ch !== "#" && ch !== " " && ch !== "\t") {
      if (/[A-Za-z]/.test(ch)) {
        const date = matchDateAt(text, i);
        if (date) candidates.push({ end: date.end, kind: "date" });
      } else if (/[0-9]/.test(ch)) {
        const date = matchDateAt(text, i);
        if (date) candidates.push({ end: date.end, kind: "date" });
        const time = matchTimeAt(text, i);
        if (time) candidates.push({ end: time.end, kind: "time" });
      }
    }

    let best: Candidate | undefined;
    for (const candidate of candidates) {
      if (!best || candidate.end > best.end) best = candidate;
    }
    if (best && !inExcluded(excluded, i, best.end)) {
      spans.push(makeSpan(i, best.end, best.kind, best.status));
      i = best.end;
    } else {
      i++;
    }
  }
  return spans;
}
