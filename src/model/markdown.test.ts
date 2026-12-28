import { describe, expect, it } from "vitest";
import { isSafeLinkUrl, parseInlineMarkdown } from "./markdown";

function render(text: string): string {
  return parseInlineMarkdown(text)
    .map((s) => {
      let out = s.text;
      if (s.code) out = `\`${out}\``;
      if (s.strike) out = `~~${out}~~`;
      if (s.italic) out = `*${out}*`;
      if (s.bold) out = `**${out}**`;
      if (s.link) out = `[${out}](${s.link})`;
      return out;
    })
    .join("");
}

describe("inline markdown rich text", () => {
  it("renders bold, italic, strike, code and links without markers", () => {
    const segs = parseInlineMarkdown("A **bold** *italic* ~~gone~~ `x = 1` [site](https://example.com/a)");
    expect(segs.map((s) => s.text)).toEqual(["A ", "bold", " ", "italic", " ", "gone", " ", "x = 1", " ", "site"]);
    expect(segs[1]).toMatchObject({ bold: true, italic: false, strike: false, code: false, link: null });
    expect(segs[3]).toMatchObject({ italic: true, bold: false });
    expect(segs[5]).toMatchObject({ strike: true });
    expect(segs[7]).toMatchObject({ code: true });
    expect(segs[9]).toMatchObject({ link: "https://example.com/a" });
    expect(segs.map((s) => s.text).join("")).toBe("A bold italic gone x = 1 site");
  });

  it("tracks source offsets after hidden markers", () => {
    const text = "**bold** and *it* `code` [x](https://a.test)";
    for (const seg of parseInlineMarkdown(text)) {
      expect(text.slice(seg.sourceStart, seg.sourceStart + seg.text.length)).toBe(seg.text);
    }
  });

  it("supports nested emphasis and styling inside links", () => {
    const segs = parseInlineMarkdown("**bold *and italic*** and **[link](https://a.test)**");
    expect(segs.find((s) => s.text === "and italic")).toMatchObject({ bold: true, italic: true });
    expect(segs.find((s) => s.text === "link")).toMatchObject({ bold: true, link: "https://a.test" });
  });

  it("leaves unmatched and empty markers literal", () => {
    expect(render("**open")).toBe("**open");
    expect(render("*open")).toBe("*open");
    expect(render("~~open")).toBe("~~open");
    expect(render("`open")).toBe("`open");
    expect(render("****")).toBe("****");
    expect(render("[open](https://a.test")).toBe("[open](https://a.test");
  });

  it("only turns safe URLs into links", () => {
    expect(isSafeLinkUrl("https://example.com")).toBe(true);
    expect(isSafeLinkUrl("http://localhost:8787/x")).toBe(true);
    expect(isSafeLinkUrl("mailto:a@example.com")).toBe(true);
    expect(isSafeLinkUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeLinkUrl("data:text/html,hi")).toBe(false);
    expect(isSafeLinkUrl("ftp://example.com")).toBe(false);
    expect(isSafeLinkUrl("https://")).toBe(false);
    expect(isSafeLinkUrl("https://example.com/a b")).toBe(false);
    const segs = parseInlineMarkdown("[x](javascript:alert(1))");
    expect(segs.every((s) => s.link === null)).toBe(true);
    expect(segs.map((s) => s.text).join("")).toBe("[x](javascript:alert(1))");
  });

  it("keeps raw HTML escaped as literal text", () => {
    const text = "<img src=x onerror=alert(1)> **safe**";
    const segs = parseInlineMarkdown(text);
    expect(segs.map((s) => s.text).join("")).toBe("<img src=x onerror=alert(1)> safe");
  });

  it("parses inline and display math without touching markdown inside it", () => {
    const text = "Energy $E = mc^2$ and \\(x_1 * y\\) then $$\\frac{a}{b}$$";
    const segs = parseInlineMarkdown(text);
    const math = segs.filter((s) => s.math != null);
    expect(math.map((s) => s.math)).toEqual(["E = mc^2", "x_1 * y", "\\frac{a}{b}"]);
    expect(math.map((s) => s.mathDisplay)).toEqual([false, false, true]);
    expect(segs.map((s) => s.text).join("")).toBe(text);
    expect(segs.some((s) => s.italic || s.bold)).toBe(false);
  });

  it("leaves currency and escaped dollars literal", () => {
    expect(parseInlineMarkdown("$5 and $10").map((s) => s.text).join("")).toBe("$5 and $10");
    expect(parseInlineMarkdown("$ x $").map((s) => s.text).join("")).toBe("$ x $");
    expect(parseInlineMarkdown("cost \\$5").map((s) => s.text).join("")).toBe("cost $5");
    expect(parseInlineMarkdown("$5 and $10").every((s) => s.math == null)).toBe(true);
  });
});
