import { describe, expect, it } from "vitest";
import { parseRichText } from "./richText";

describe("rich text composition", () => {
  it("runs semantic highlighting inside bold/italic/link text", () => {
    const text = "**tomorrow 9am** *todo* [Dec 27](https://a.test)";
    const segs = parseRichText(text, { locale: "en-US" });
    const dates = segs.filter((s) => s.semanticKind === "date");
    expect(dates.map((s) => s.text)).toEqual(["tomorrow", "Dec 27"]);
    expect(dates[0]).toMatchObject({ bold: true, semanticClass: "tok-date" });
    expect(dates[1]).toMatchObject({ link: "https://a.test", semanticClass: "tok-date" });
    const status = segs.find((s) => s.semanticKind === "status");
    expect(status).toMatchObject({ text: "todo", italic: true, semanticClass: "tok-status tok-todo" });
    const time = segs.find((s) => s.semanticKind === "time");
    expect(time).toMatchObject({ text: "9am", bold: true, semanticClass: "tok-time" });
  });

  it("suppresses semantic highlighting inside inline code", () => {
    const text = "`tomorrow #todo 9am` tomorrow";
    const segs = parseRichText(text, { locale: "en-US" });
    const code = segs.find((s) => s.code)!;
    expect(code.text).toBe("tomorrow #todo 9am");
    expect(code.semanticClass).toBeNull();
    expect(segs.filter((s) => s.semanticClass !== null).map((s) => s.text)).toEqual(["tomorrow"]);
  });

  it("keeps source offsets pointing at the original text through markdown and tokens", () => {
    const text = "**tomorrow 9am** and [Dec 27](https://a.test) `tomorrow`";
    for (const seg of parseRichText(text, { locale: "en-US" })) {
      expect(text.slice(seg.sourceStart, seg.sourceStart + seg.text.length)).toBe(seg.text);
    }
  });

  it("suppresses semantic highlighting inside math", () => {
    const segs = parseRichText("$tomorrow #todo 9am$ tomorrow", { locale: "en-US" });
    expect(segs.filter((s) => s.math != null)).toHaveLength(1);
    expect(segs.find((s) => s.math != null)).toMatchObject({
      math: "tomorrow #todo 9am",
      semanticKind: null,
      semanticClass: null,
    });
    expect(segs.filter((s) => s.semanticClass !== null).map((s) => s.text)).toEqual(["tomorrow"]);
  });

  it("returns literal segments for plain text", () => {
    const segs = parseRichText("plain text", { locale: "en-US" });
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({
      text: "plain text",
      sourceStart: 0,
      bold: false,
      italic: false,
      code: false,
      link: null,
      semanticClass: null,
    });
  });
});
