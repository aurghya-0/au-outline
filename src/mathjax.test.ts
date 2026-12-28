import { describe, expect, it } from "vitest";
import { convertTexToSvg } from "./mathjaxEngine";

describe("MathJax SVG conversion", () => {
  it("renders TeX into a self-contained SVG", () => {
    const svg = convertTexToSvg("e^{i\\pi}+1=0", false);
    expect(svg).toContain("<svg");
    expect(svg).toContain("viewBox=");
    expect(svg).toContain("<path");
    expect(svg).not.toContain("javascript:");
  });

  it("renders display math and strips unsafe HTML/link output", () => {
    const svg = convertTexToSvg("\\frac{a}{b}", true);
    expect(svg).toContain("<svg");
    expect(svg).toContain("<path");
    const unsafe = convertTexToSvg("\\href{javascript:alert(1)}{x}", false);
    expect(unsafe).not.toContain("<a ");
    expect(unsafe).not.toContain("javascript:");
  });
});
