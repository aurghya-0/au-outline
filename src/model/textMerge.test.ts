import { describe, expect, it } from "vitest";
import { mergeRemoteText } from "./textMerge";

describe("mergeRemoteText", () => {
  it("preserves both concurrent insertions at the same point", () => {
    expect(mergeRemoteText("Base row", "Base row online", "Base row offline")).toBe(
      "Base row offline online",
    );
  });

  it("handles edits on disjoint sides", () => {
    expect(mergeRemoteText("abcdef", "abcdef!", "Abcdef")).toBe("Abcdef!");
    expect(mergeRemoteText("abcdef", "Abcdef", "abcdef!")).toBe("Abcdef!");
  });

  it("returns the other side when one side is unchanged", () => {
    expect(mergeRemoteText("same", "same", "remote")).toBe("remote");
    expect(mergeRemoteText("same", "local", "same")).toBe("local");
  });

  it("keeps both inserted texts for overlapping replacements", () => {
    expect(mergeRemoteText("abc", "aXYc", "aZc")).toBe("aZXYc");
  });
});
