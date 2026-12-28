/**
 * Safe inline Markdown for the simple rich-text model.
 *
 * Markdown source stays plain text in Loro; this parser only produces render
 * segments. Markers are omitted from the rendered text while `sourceStart` keeps
 * each segment's offset in the original row so token editing can map back.
 */

export interface StyledSegment {
  text: string;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  link: string | null;
  /** Offset of this segment's text in the original Markdown source. */
  sourceStart: number;
  /** Inline node mirror `((nodeId))` / `((nodeId|alias))`. */
  mirrorId?: string | null;
  mirrorAlias?: string | null;
}

interface Style {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  link: string | null;
}

const BASE_STYLE: Style = { bold: false, italic: false, strike: false, link: null };

export function isSafeLinkUrl(raw: string): boolean {
  const url = raw.trim();
  if (url.length === 0 || /[\s\u0000-\u001f]/.test(url)) return false;
  const lower = url.toLowerCase();
  if (!lower.startsWith("http://") && !lower.startsWith("https://") && !lower.startsWith("mailto:")) {
    return false;
  }
  try {
    const parsed = new URL(url);
    if (lower.startsWith("mailto:")) return parsed.protocol === "mailto:" && parsed.pathname.length > 0;
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function findClose(text: string, from: number, end: number, delim: "**" | "*" | "~~"): number {
  for (let i = from; i < end; i++) {
    if (delim === "~~") {
      if (text[i] === "~" && text[i + 1] === "~" && i > from) return i;
      continue;
    }
    if (text[i] !== "*") continue;
    if (delim === "**") {
      if (i + 1 < end && text[i + 1] === "*" && i > from) {
        // `***` at the end closes an inner italic then the outer bold.
        if (i + 2 < end && text[i + 2] === "*") return i + 1;
        return i;
      }
      continue;
    }
    // Single `*`: skip bold `**` pairs and require a non-empty body.
    if (i + 1 < end && text[i + 1] === "*") {
      i++;
      continue;
    }
    if (i > from) return i;
  }
  return -1;
}

function parseRange(
  text: string,
  start: number,
  end: number,
  style: Style,
  out: StyledSegment[],
): void {
  let i = start;
  let literalStart = -1;
  let literal = "";

  const flush = (): void => {
    if (literal.length === 0) return;
    out.push({
      text: literal,
      bold: style.bold,
      italic: style.italic,
      strike: style.strike,
      code: false,
      link: style.link,
      sourceStart: literalStart,
    });
    literal = "";
    literalStart = -1;
  };
  const pushLiteral = (from: number, to: number): void => {
    if (to <= from) return;
    if (literal.length === 0) literalStart = from;
    literal += text.slice(from, to);
  };

  while (i < end) {
    const ch = text[i]!;

    if (ch === "(" && text[i + 1] === "(") {
      const close = text.indexOf("))", i + 2);
      if (close > i + 2 && close < end) {
        const body = text.slice(i + 2, close);
        const bar = body.indexOf("|");
        const id = bar < 0 ? body : body.slice(0, bar);
        const alias = bar < 0 ? null : body.slice(bar + 1) || null;
        if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)) {
          flush();
          out.push({
            text: alias ?? id,
            bold: style.bold,
            italic: style.italic,
            strike: style.strike,
            code: false,
            link: style.link,
            sourceStart: i,
            mirrorId: id,
            mirrorAlias: alias,
          });
          i = close + 2;
          continue;
        }
      }
    }

    if (ch === "`") {
      const close = text.indexOf("`", i + 1);
      if (close > i + 1 && close < end) {
        flush();
        out.push({
          text: text.slice(i + 1, close),
          bold: style.bold,
          italic: style.italic,
          strike: style.strike,
          code: true,
          link: style.link,
          sourceStart: i + 1,
        });
        i = close + 1;
        continue;
      }
    }

    if (ch === "*" && text[i + 1] === "*") {
      const close = findClose(text, i + 2, end, "**");
      if (close > i + 2) {
        flush();
        parseRange(text, i + 2, close, { ...style, bold: true }, out);
        i = close + 2;
        continue;
      }
    }

    if (ch === "*" && text[i + 1] !== "*") {
      const close = findClose(text, i + 1, end, "*");
      if (close > i + 1) {
        flush();
        parseRange(text, i + 1, close, { ...style, italic: true }, out);
        i = close + 1;
        continue;
      }
    }

    if (ch === "~" && text[i + 1] === "~") {
      const close = findClose(text, i + 2, end, "~~");
      if (close > i + 2) {
        flush();
        parseRange(text, i + 2, close, { ...style, strike: true }, out);
        i = close + 2;
        continue;
      }
    }

    if (ch === "[") {
      const mid = text.indexOf("](", i + 1);
      if (mid > i + 1 && mid + 2 < end) {
        const closeParen = text.indexOf(")", mid + 2);
        if (closeParen > mid + 2 && closeParen < end) {
          const labelEnd = mid;
          const url = text.slice(mid + 2, closeParen).trim();
          if (isSafeLinkUrl(url)) {
            flush();
            parseRange(text, i + 1, labelEnd, { ...style, link: url }, out);
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    pushLiteral(i, i + 1);
    i++;
  }
  flush();
}

/** Parse inline Markdown into styled text segments, hiding markers. */
export function parseInlineMarkdown(text: string): StyledSegment[] {
  if (text.length === 0) return [];
  const out: StyledSegment[] = [];
  parseRange(text, 0, text.length, BASE_STYLE, out);
  if (out.length === 0) {
    return [
      {
        text,
        bold: false,
        italic: false,
        strike: false,
        code: false,
        link: null,
        sourceStart: 0,
      },
    ];
  }
  return out;
}
