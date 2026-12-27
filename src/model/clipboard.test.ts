import { describe, expect, it } from "vitest";
import {
  buildClipboardNodes,
  parsePlainText,
  parseSubtree,
  serializeSubtree,
  toMarkdown,
  toOpml,
  toPlainText,
} from "./clipboard";
import { OutlineState } from "./state";
import type { NodeState } from "./types";

function node(parentId: string | null, rank: string, extra: Partial<NodeState> = {}): NodeState {
  return { parentId, rank, collapsed: false, deleted: false, ...extra };
}

function sampleState(): OutlineState {
  const s = new OutlineState();
  s.applyNode("a", node(null, "a0"));
  s.applyNode("b", node(null, "a1"));
  s.applyNode("a1", node("a", "a0"));
  s.applyNode("a2", node("a", "a1", { collapsed: true }));
  s.applyNode("a2x", node("a2", "a0"));
  s.applyNode("gone", node(null, "a2", { deleted: true }));
  s.applyNode("orphan", node("gone", "a0"));
  return s;
}

const texts: Record<string, string> = {
  a: "Alpha",
  b: "Beta\nsecond line",
  a1: "Alpha one",
  a2: "Alpha two",
  a2x: "hidden child",
  orphan: "orphan child",
};
const getText = (id: string) => texts[id] ?? "";

describe("clipboard serialization", () => {
  it("builds a subtree preserving collapse state and skipping deleted nodes", () => {
    const s = sampleState();
    expect(buildClipboardNodes(s, ["a", "gone", "missing", "b"], getText)).toEqual([
      {
        text: "Alpha",
        children: [
          { text: "Alpha one", children: [] },
          { text: "Alpha two", collapsed: true, children: [{ text: "hidden child", children: [] }] },
        ],
      },
      { text: "Beta\nsecond line", children: [] },
    ]);
  });

  it("round-trips the internal payload and rejects malformed data", () => {
    const s = sampleState();
    const json = serializeSubtree(s, ["a", "b"], getText);
    const parsed = parseSubtree(json);
    expect(parsed).toEqual(buildClipboardNodes(s, ["a", "b"], getText));
    expect(parseSubtree("{")).toBeNull();
    expect(parseSubtree(JSON.stringify({ kind: "other", version: 1, nodes: [] }))).toBeNull();
    expect(parseSubtree(JSON.stringify({ kind: "au-outline/subtree", version: 2, nodes: [] }))).toBeNull();
    expect(parseSubtree(JSON.stringify({ kind: "au-outline/subtree", version: 1, nodes: [{ text: 1, children: [] }] }))).toBeNull();
    expect(parseSubtree(JSON.stringify({ kind: "au-outline/subtree", version: 1, nodes: [{ text: "x" }] }))).toBeNull();
  });

  it("renders markdown with nested bullets and multi-line continuation", () => {
    const s = sampleState();
    const nodes = buildClipboardNodes(s, ["a", "b"], getText);
    expect(toMarkdown(nodes)).toBe(
      [
        "- Alpha",
        "  - Alpha one",
        "  - Alpha two",
        "    - hidden child",
        "- Beta",
        "  second line",
      ].join("\n"),
    );
  });

  it("renders tab-indented plain text", () => {
    const s = sampleState();
    const nodes = buildClipboardNodes(s, ["a"], getText);
    expect(toPlainText(nodes)).toBe(["Alpha", "\tAlpha one", "\tAlpha two", "\t\thidden child"].join("\n"));
  });

  it("renders OPML with escaped text attributes and nested outlines", () => {
    const nodes = [
      { text: 'A & "B" <c>', children: [{ text: "kid", children: [] }] },
      { text: "plain", children: [] },
    ];
    expect(toOpml(nodes, "My <title> & co")).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<opml version="2.0">',
        "  <head>",
        "    <title>My &lt;title&gt; &amp; co</title>",
        "  </head>",
        "  <body>",
        '    <outline text="A &amp; &quot;B&quot; &lt;c&gt;">',
        '      <outline text="kid"/>',
        "    </outline>",
        '    <outline text="plain"/>',
        "  </body>",
        "</opml>",
        "",
      ].join("\n"),
    );
  });
});

describe("parsePlainText", () => {
  it("maps 2-space indentation to depth", () => {
    expect(parsePlainText("one\n  two\n    three\n  four\nfive")).toEqual([
      {
        text: "one",
        children: [
          { text: "two", children: [{ text: "three", children: [] }] },
          { text: "four", children: [] },
        ],
      },
      { text: "five", children: [] },
    ]);
  });

  it("maps 4-space and tab indentation to depth", () => {
    expect(parsePlainText("one\n    two\n\tthree\n")).toEqual([
      {
        text: "one",
        children: [
          { text: "two", children: [] },
          { text: "three", children: [] },
        ],
      },
    ]);
  });

  it("handles windows newlines, skips blank lines, keeps deeper first-line indent as root", () => {
    expect(parsePlainText("  first\r\n\r\n    deeper\r\n")).toEqual([
      { text: "first", children: [{ text: "deeper", children: [] }] },
    ]);
  });

  it("returns no nodes for blank input", () => {
    expect(parsePlainText("")).toEqual([]);
    expect(parsePlainText("\n \n\t\n")).toEqual([]);
  });

  it("handles a paste jumping several indent levels in one step as one new level", () => {
    expect(parsePlainText("a\n      b\nnormal")).toEqual([
      { text: "a", children: [{ text: "b", children: [] }] },
      { text: "normal", children: [] },
    ]);
  });
});
