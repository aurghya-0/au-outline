import type * as MathJaxEngine from "./mathjaxEngine";

const cache = new Map<string, string>();
let engine: Promise<typeof MathJaxEngine> | null = null;

function cacheKey(source: string, display: boolean): string {
  return `${display ? "D" : "I"}:${source}`;
}

export function cachedMathJax(source: string, display: boolean): string | undefined {
  return cache.get(cacheKey(source, display));
}

export async function renderMathJax(source: string, display: boolean): Promise<string> {
  const key = cacheKey(source, display);
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  engine ??= import("./mathjaxEngine");
  const { convertTexToSvg } = await engine;
  const svg = convertTexToSvg(source, display);
  cache.set(key, svg);
  return svg;
}

export function clearMathJaxCache(): void {
  cache.clear();
}
