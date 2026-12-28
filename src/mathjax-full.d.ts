declare module "mathjax-full/js/mathjax.js" {
  export const mathjax: {
    document(
      document: unknown,
      options: unknown,
    ): { convert(source: string, options: { display: boolean }): unknown };
  };
}

declare module "mathjax-full/js/input/tex.js" {
  export class TeX {
    constructor(options?: { packages?: string[] });
  }
}

declare module "mathjax-full/js/output/svg.js" {
  export class SVG {
    constructor(options?: { fontCache?: "local" | "global" | "none" });
  }
}

declare module "mathjax-full/js/adaptors/liteAdaptor.js" {
  export function liteAdaptor(): {
    outerHTML(node: unknown): string;
    tags(node: unknown, name: string): unknown[];
  };
}

declare module "mathjax-full/js/handlers/html.js" {
  export function RegisterHTMLHandler(adaptor: unknown): void;
}

declare module "mathjax-full/js/input/tex/AllPackages.js" {
  export const AllPackages: string[];
}
