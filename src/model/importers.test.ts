import { describe, expect, it } from "vitest";
import type { ClipboardNode } from "./clipboard";
import { toMarkdown, toOpml } from "./clipboard";
import {
  detectImportFormat,
  parseImport,
  parseMarkdownOutline,
  parseOpmlOutline,
} from "./importers";

function simple(nodes: ClipboardNode[]): unknown {
  return nodes.map((n) => ({ text: n.text, children: simple(n.children) }));
}

describe("Markdown outline import", () => {
  it("parses nested unordered and ordered lists with mixed indentation", () => {
    const md = [
      "- A",
      "  - A1",
      "    - A1a",
      "  1. A2",
      "- B",
      "\t+ B1",
    ].join("\n");
    expect(simple(parseMarkdownOutline(md))).toEqual([
      { text: "A", children: [{ text: "A1", children: [{ text: "A1a", children: [] }] }, { text: "A2", children: [] }] },
      { text: "B", children: [{ text: "B1", children: [] }] },
    ]);
  });

  it("nests headings by level and attaches list items to the active heading", () => {
    const md = [
      "# Project",
      "intro",
      "- Task 1",
      "  - Sub",
      "## Section",
      "- Task 2",
      "### Deep",
      "plain",
    ].join("\n");
    expect(simple(parseMarkdownOutline(md))).toEqual([
      {
        text: "Project",
        children: [
          { text: "intro", children: [] },
          { text: "Task 1", children: [{ text: "Sub", children: [] }] },
          {
            text: "Section",
            children: [
              { text: "Task 2", children: [] },
              { text: "Deep", children: [{ text: "plain", children: [] }] },
            ],
          },
        ],
      },
    ]);
  });

  it("round-trips the app's Markdown export including multiline rows", () => {
    const nodes: ClipboardNode[] = [
      {
        text: "A",
        children: [
          { text: "A1", children: [] },
          { text: "line1\nline2", children: [] },
        ],
      },
      { text: "B **bold** `code`", children: [] },
    ];
    const md = toMarkdown(nodes);
    expect(simple(parseMarkdownOutline(md))).toEqual(simple(nodes));
  });

  it("rejects too-deep and malformed input sizes", () => {
    const deep = Array.from({ length: 205 }, (_, i) => `${" ".repeat(i * 2)}- n${i}`).join("\n");
    expect(() => parseMarkdownOutline(deep)).toThrow(/deeply nested/);
    expect(() => parseMarkdownOutline("x".repeat(5 * 1024 * 1024 + 1))).toThrow(/too large/);
  });
});

describe("OPML import", () => {
  it("round-trips the app's OPML export", () => {
    const nodes: ClipboardNode[] = [
      {
        text: "A & <B>",
        children: [{ text: "A1\nline2", children: [] }],
      },
      { text: "\"quoted\"", children: [] },
    ];
    const xml = toOpml(nodes, "Doc & <title>");
    expect(simple(parseOpmlOutline(xml))).toEqual(simple(nodes));
  });

  it("supports single quotes, entities, self-closing tags and title fallback", () => {
    const xml = `<?xml version="1.0"?>
      <opml version="2.0"><body>
        <outline text='One &amp; &#x32;'><outline title="Child" /></outline>
        <outline text="Two"></outline>
      </body></opml>`;
    expect(simple(parseOpmlOutline(xml))).toEqual([
      { text: "One & 2", children: [{ text: "Child", children: [] }] },
      { text: "Two", children: [] },
    ]);
  });

  it("rejects malformed OPML and detects format by file extension", () => {
    expect(() => parseOpmlOutline("<opml><body></body></opml>")).toThrow(/no OPML outline/);
    expect(() => parseOpmlOutline("<outline text='x'></opml>")).toThrow(/invalid OPML/);
    expect(() => parseOpmlOutline("</outline>")).toThrow(/invalid OPML/);
    expect(detectImportFormat("notes.OPML")).toBe("opml");
    expect(detectImportFormat("notes.md")).toBe("markdown");
    expect(parseImport("- x", detectImportFormat("a.md"))).toHaveLength(1);
  });
});
