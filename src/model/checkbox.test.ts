import { describe, expect, it } from "vitest";
import { splitCheckboxText, toggleCheckboxText, parseCheckboxPrefix } from "./checkbox";
import { toMarkdown } from "./clipboard";
import { parseMarkdownOutline } from "./importers";

describe("markdown checkboxes", () => {
  it("parses unchecked and checked markers with leading whitespace or a list bullet", () => {
    expect(parseCheckboxPrefix("[ ] Buy milk")).toEqual({
      checked: false,
      markerStart: 0,
      markerEnd: 3,
      bodyStart: 4,
      body: "Buy milk",
    });
    expect(parseCheckboxPrefix("  [X] Done")).toMatchObject({ checked: true, body: "Done" });
    expect(parseCheckboxPrefix("- [x] Imported")).toMatchObject({ checked: true, body: "Imported" });
    expect(parseCheckboxPrefix("[ ]")).toMatchObject({ checked: false, body: "" });
    expect(parseCheckboxPrefix("[x]")).toMatchObject({ checked: true, body: "" });
  });

  it("ignores ordinary brackets and text containing a marker mid-row", () => {
    expect(parseCheckboxPrefix("Buy milk [ ] later")).toBeNull();
    expect(parseCheckboxPrefix("[link](https://a.test)")).toBeNull();
    expect(parseCheckboxPrefix("[ ]todo")).toBeNull();
    expect(parseCheckboxPrefix("plain")).toBeNull();
  });

  it("splits the visual prefix from the editable body", () => {
    expect(splitCheckboxText("  - [x] Done")).toEqual({
      prefix: "  - [x] ",
      body: "Done",
      checkbox: {
        checked: true,
        markerStart: 4,
        markerEnd: 7,
        bodyStart: 8,
        body: "Done",
      },
    });
    expect(splitCheckboxText("Plain")).toEqual({ prefix: "", body: "Plain", checkbox: null });
  });

  it("toggles only the marker and prefixes plain rows with an unchecked box", () => {
    expect(toggleCheckboxText("[ ] Buy milk")).toEqual({ text: "[x] Buy milk", checked: true });
    expect(toggleCheckboxText("[x] Buy milk")).toEqual({ text: "[ ] Buy milk", checked: false });
    expect(toggleCheckboxText("  - [X] Done")).toEqual({ text: "  - [ ] Done", checked: false });
    expect(toggleCheckboxText("Buy milk")).toEqual({ text: "[ ] Buy milk", checked: false });
    expect(toggleCheckboxText("")).toEqual({ text: "[ ] ", checked: false });
  });

  it("round-trips Markdown task list items through import and export", () => {
    const nodes = parseMarkdownOutline("- [ ] Open task\n  - [x] Done child\n- Plain\n");
    expect(nodes).toEqual([
      {
        text: "[ ] Open task",
        children: [{ text: "[x] Done child", children: [] }],
      },
      { text: "Plain", children: [] },
    ]);
    expect(toMarkdown(nodes)).toBe("- [ ] Open task\n  - [x] Done child\n- Plain");
  });
});
