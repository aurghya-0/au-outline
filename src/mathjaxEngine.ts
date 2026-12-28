import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { AllPackages } from "mathjax-full/js/input/tex/AllPackages.js";

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);

// Raw HTML/URL packages are excluded; output is additionally sanitized below.
const tex = new TeX({ packages: AllPackages.filter((name) => name !== "html") });
const svg = new SVG({ fontCache: "none" });
const document = mathjax.document("", { InputJax: tex, OutputJax: svg });

function sanitizeSvg(markup: string): string {
  return markup
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, "")
    .replace(/\srole="img"/g, "")
    .replace(/<a\b/gi, "<g")
    .replace(/<\/a>/gi, "</g>")
    .replace(
      /\s(?:href|xlink:href)\s*=\s*("(?!(?:https?:|mailto:|#))[^"]*"|'(?!(?:https?:|mailto:|#))[^']*')/gi,
      "",
    );
}

export function convertTexToSvg(source: string, display: boolean): string {
  const node = document.convert(source, { display });
  const nodes = adaptor.tags(node, "svg");
  if (nodes.length === 0) throw new Error("MathJax produced no SVG output");
  return sanitizeSvg(adaptor.outerHTML(nodes[0]!));
}
