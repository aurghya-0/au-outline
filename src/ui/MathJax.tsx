import { useEffect, useState } from "react";
import { cachedMathJax, renderMathJax } from "../mathjax";

export function MathJax({
  source,
  display = false,
  raw,
}: {
  source: string;
  display?: boolean;
  raw?: string;
}) {
  const [svg, setSvg] = useState<string | null>(() => cachedMathJax(source, display) ?? null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    const cached = cachedMathJax(source, display);
    if (cached !== undefined) {
      setSvg(cached);
      setError(false);
      return;
    }
    setSvg(null);
    setError(false);
    void renderMathJax(source, display).then(
      (rendered) => {
        if (alive) setSvg(rendered);
      },
      () => {
        if (alive) setError(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [display, source]);

  if (svg !== null) {
    return (
      <span
        className={`math ${display ? "math-display" : "math-inline"}`}
        role="img"
        aria-label={`${display ? "Display math" : "Math"}: ${source}`}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    );
  }
  return (
    <code
      className={`math-source${error ? " math-error" : ""}`}
      title={error ? "Invalid TeX expression" : "Rendering math…"}
    >
      {raw ?? source}
    </code>
  );
}
