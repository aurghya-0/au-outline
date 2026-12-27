import { describe, expect, it } from "vitest";
import { tokenize } from "./highlight";
import type { HighlightKind, TokenSpan } from "./highlight";

function tokens(text: string): Array<{ text: string; kind: HighlightKind; className: string }> {
  return tokenize(text).map((span: TokenSpan) => ({
    text: text.slice(span.start, span.end),
    kind: span.kind,
    className: span.className,
  }));
}

function texts(text: string): string[] {
  return tokenize(text).map((span) => text.slice(span.start, span.end));
}

describe("inline semantic highlighting", () => {
  it("recognises hash and leading statuses with word boundaries", () => {
    expect(tokens("#todo buy milk")).toEqual([
      { text: "#todo", kind: "status", className: "tok-status tok-todo" },
    ]);
    expect(texts("#Doing thing #DONE")).toEqual(["#Doing", "#DONE"]);
    expect(tokens("#Doing thing #DONE")).toEqual([
      { text: "#Doing", kind: "status", className: "tok-status tok-doing" },
      { text: "#DONE", kind: "status", className: "tok-status tok-done" },
    ]);
    expect(tokens("todo first")).toEqual([
      { text: "todo", kind: "status", className: "tok-status tok-todo" },
    ]);
    expect(tokens("  \tdone thing")).toEqual([
      { text: "done", kind: "status", className: "tok-status tok-done" },
    ]);
    expect(texts("not a todo")).toEqual([]);
    expect(texts("todolist doingish #todoish")).toEqual([]);
    expect(texts("foo#todo ##done")).toEqual([]);
    expect(texts("2026-12-28 todo")).toEqual(["2026-12-28"]);
  });

  it("recognises relative dates, weekdays and calendar dates", () => {
    expect(texts("TODAY tomorrow yesterday")).toEqual(["TODAY", "tomorrow", "yesterday"]);
    expect(texts("Monday Tuesday Wednesday Thursday Friday Saturday Sunday")).toEqual([
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
      "Sunday",
    ]);
    expect(texts("Mon Tue Wed Thu Fri Sat Sun")).toEqual([
      "Mon",
      "Tue",
      "Wed",
      "Thu",
      "Fri",
      "Sat",
      "Sun",
    ]);
    expect(tokens("Dec 27 and 27 Dec")).toEqual([
      { text: "Dec 27", kind: "date", className: "tok-date" },
      { text: "27 Dec", kind: "date", className: "tok-date" },
    ]);
    expect(texts("December 31 31 December Feb 29")).toEqual([
      "December 31",
      "31 December",
      "Feb 29",
    ]);
    expect(texts("Dec   27\t27\tDec")).toEqual(["Dec   27", "27\tDec"]);
    expect(texts("2026-12-28 2024-02-29")).toEqual(["2026-12-28", "2024-02-29"]);
    expect(texts("2025-02-29 2026-02-30 2026-13-01 2026-00-10 2026-04-31")).toEqual([]);
    expect(texts("2100-02-29 1900-02-29")).toEqual([]);
    expect(texts("Feb 30, Apr 31, Dec 0, Dec 32, Dec 127, Dec27")).toEqual([]);
    expect(texts("tomorrowish Mondayx xDec 27, Dec 27th")).toEqual([]);
  });

  it("recognises 24h, am/pm and range times", () => {
    expect(texts("14:00 09:05 9:05 9am 9:30pm 12:00am 12:59pm")).toEqual([
      "14:00",
      "09:05",
      "9:05",
      "9am",
      "9:30pm",
      "12:00am",
      "12:59pm",
    ]);
    expect(texts("24:00 12:60 13pm 0am 9:5pm 9amx x9am 12:30:45")).toEqual([]);
    expect(tokens("14:00-15:30")).toEqual([
      { text: "14:00-15:30", kind: "time", className: "tok-time" },
    ]);
    expect(texts("9am-5pm 9:30am - 11:00am")).toEqual(["9am-5pm", "9:30am - 11:00am"]);
    // A broken range still highlights the valid leading time.
    expect(texts("14:00-25:00")).toEqual(["14:00"]);
  });

  it("wraps a date and/or time after ! as a reminder", () => {
    expect(tokens("call !tomorrow 9am please")).toEqual([
      { text: "!tomorrow 9am", kind: "reminder", className: "tok-reminder" },
    ]);
    expect(texts("!2026-12-28 14:00")).toEqual(["!2026-12-28 14:00"]);
    expect(texts("!today !9am !14:00-15:30 !Dec 27 9am")).toEqual([
      "!today",
      "!9am",
      "!14:00-15:30",
      "!Dec 27 9am",
    ]);
    expect(texts("!9am tomorrow")).toEqual(["!9am tomorrow"]);
    // A space after ! breaks the reminder; the date/time still highlight normally.
    expect(tokens("! tomorrow 9am")).toEqual([
      { text: "tomorrow", kind: "date", className: "tok-date" },
      { text: "9am", kind: "time", className: "tok-time" },
    ]);
    expect(texts("!tomorrowish !2026-02-30 !13pm")).toEqual([]);
    expect(texts("word!today")).toEqual(["today"]);
    expect(texts("wow !tomorrow 9am, really")).toEqual(["!tomorrow 9am"]);
  });

  it("combines tokens in order and resolves overlap by longest match", () => {
    expect(
      tokens("todo Monday Dec 27 14:00-15:30 !tomorrow 9am 2026-12-28 #done").map((t) => [
        t.text,
        t.kind,
      ]),
    ).toEqual([
      ["todo", "status"],
      ["Monday", "date"],
      ["Dec 27", "date"],
      ["14:00-15:30", "time"],
      ["!tomorrow 9am", "reminder"],
      ["2026-12-28", "date"],
      ["#done", "status"],
    ]);
  });

  it("ignores tokens inside URLs and email addresses", () => {
    expect(texts("https://example.com/today?at=14:00#todo")).toEqual([]);
    expect(texts("www.example.com/2026-12-28/tomorrow")).toEqual([]);
    expect(texts("todo@example.com today@example.com")).toEqual([]);
    expect(texts("todo visit https://example.com/today then tomorrow")).toEqual([
      "todo",
      "tomorrow",
    ]);
    expect(texts("see (https://example.com/Dec%2027) Dec 27")).toEqual(["Dec 27"]);
  });

  it("recognises localized month and weekday names with the locale option", () => {
    const de = tokenize("Dezember 28 Montag 9am", { locale: "de-DE" });
    expect(de.map((s) => ["Dezember 28 Montag 9am".slice(s.start, s.end), s.kind])).toEqual([
      ["Dezember 28", "date"],
      ["Montag", "date"],
      ["9am", "time"],
    ]);
    const fr = tokenize("28 décembre lundi", { locale: "fr-FR" });
    expect(fr.map((s) => ["28 décembre lundi".slice(s.start, s.end), s.kind])).toEqual([
      ["28 décembre", "date"],
      ["lundi", "date"],
    ]);
    // English still works when the UI locale is not English.
    expect(texts("Dec 27")).toEqual(["Dec 27"]);
  });

  it("returns spans in ascending non-overlapping order", () => {
    const text = "do #todo 2026-12-28 09:30 !Dec 27 9am 2025-02-29 #done";
    const spans = tokenize(text);
    expect(spans.map((s) => s.kind)).toEqual(["status", "date", "time", "reminder", "status"]);
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i]!.start).toBeGreaterThanOrEqual(spans[i - 1]!.end);
    }
    for (const span of spans) {
      expect(span.start).toBeGreaterThanOrEqual(0);
      expect(span.end).toBeGreaterThan(span.start);
      expect(span.end).toBeLessThanOrEqual(text.length);
    }
  });
});
