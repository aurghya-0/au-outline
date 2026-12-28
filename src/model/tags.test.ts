import { describe, expect, it } from "vitest";
import { parseTags, hasTag } from "./tags";
import { parseNodeRefs, referencesNode } from "./refs";

describe("tags", () => {
  it("parses #tag tokens with boundaries, unicode and lower-casing", () => {
    const text = "Buy #Milk and #Home_Stuff (#urgent) [#later] email@#notatag foo#bar #todo #doing #done";
    expect(parseTags(text).map((t) => t.tag)).toEqual([
      "milk",
      "home_stuff",
      "urgent",
      "later",
      "todo",
      "doing",
      "done",
    ]);
    expect(parseTags(text).map((t) => text.slice(t.start, t.end))).toEqual([
      "#Milk",
      "#Home_Stuff",
      "#urgent",
      "#later",
      "#todo",
      "#doing",
      "#done",
    ]);
    expect(hasTag(text, "Milk")).toBe(true);
    expect(hasTag(text, "#urgent")).toBe(true);
    expect(hasTag(text, "todo")).toBe(true);
    expect(hasTag("text #täg-1", "täg-1")).toBe(true);
  });

  it("ignores url fragments and bare #", () => {
    expect(parseTags("https://example.com/#frag # #1")).toEqual([]);
  });
});

describe("node references", () => {
  it("parses ids and aliases", () => {
    const text = "See ((n-123)) and ((n-456|the plan)) or ((missing))";
    expect(parseNodeRefs(text)).toEqual([
      { id: "n-123", alias: null, start: 4, end: 13 },
      { id: "n-456", alias: "the plan", start: 18, end: 36 },
      { id: "missing", alias: null, start: 40, end: 51 },
    ]);
    expect(referencesNode(text, "n-456")).toBe(true);
    expect(referencesNode(text, "nope")).toBe(false);
  });

  it("rejects malformed references", () => {
    expect(parseNodeRefs("((id with spaces)) ((|alias)) ((too" + "x".repeat(80) + "))")).toEqual([]);
  });
});
