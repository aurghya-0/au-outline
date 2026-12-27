import { describe, expect, it } from "vitest";
import { clampOffset, diffText, isHighSurrogate, isLowSurrogate } from "./diff";

function apply(oldText: string, edit: { index: number; deleteCount: number; insert: string }): string {
  return oldText.slice(0, edit.index) + edit.insert + oldText.slice(edit.index + edit.deleteCount);
}

describe("diffText", () => {
  const cases: [string, string][] = [
    ["", "hello"],
    ["hello", ""],
    ["hello", "hello world"],
    ["hello world", "hello"],
    ["hello world", "hello brave world"],
    ["hello world", "hello world!"],
    ["abc", "axc"],
    ["a😀b", "a😁b"],
    ["a😀b", "a😁😀b"],
    ["ab", "a😀b"],
    ["a😀b", "ab"],
    ["😀", "😁"],
    ["a😀b", "a😀b😀"],
    ["日本語のテキスト", "日本語の新しいテキスト"],
    ["line one\nline two", "line one\nline 2"],
    ["x".repeat(50) + "middle" + "y".repeat(50), "x".repeat(50) + "MIDDLE" + "y".repeat(50)],
  ];

  for (const [oldText, newText] of cases) {
    it(`reproduces ${JSON.stringify(oldText).slice(0, 24)} → ${JSON.stringify(newText).slice(0, 24)}`, () => {
      const edit = diffText(oldText, newText);
      expect(edit).not.toBeNull();
      expect(apply(oldText, edit!)).toBe(newText);
      // never splits a surrogate pair at either boundary
      if (edit!.index > 0 && edit!.index < oldText.length) {
        const before = oldText.charCodeAt(edit!.index - 1);
        const at = oldText.charCodeAt(edit!.index);
        expect(isHighSurrogate(before) && isLowSurrogate(at)).toBe(false);
      }
      const end = edit!.index + edit!.deleteCount;
      if (end > 0 && end < oldText.length) {
        const before = oldText.charCodeAt(end - 1);
        const at = oldText.charCodeAt(end);
        expect(isHighSurrogate(before) && isLowSurrogate(at)).toBe(false);
      }
      if (edit!.deleteCount === 0 && edit!.insert === "") {
        expect(oldText).toBe(newText);
      }
    });
  }

  it("returns null for equal strings", () => {
    expect(diffText("same", "same")).toBeNull();
    expect(diffText("", "")).toBeNull();
  });

  it("produces a minimal single edit", () => {
    expect(diffText("hello world", "hello brave world")).toEqual({
      index: 6,
      deleteCount: 0,
      insert: "brave ",
    });
    expect(diffText("a😀b", "a😁b")).toEqual({ index: 1, deleteCount: 2, insert: "😁" });
  });
});

describe("clampOffset", () => {
  it("pulls an offset inside a surrogate pair back to the pair start", () => {
    const s = "a😀b"; // a | high(1) low(2) | b
    expect(clampOffset(s, 2)).toBe(1);
    expect(clampOffset(s, 1)).toBe(1);
    expect(clampOffset(s, 3)).toBe(3);
    expect(clampOffset(s, -5)).toBe(0);
    expect(clampOffset(s, 99)).toBe(4);
  });
});
