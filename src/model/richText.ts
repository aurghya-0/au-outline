import type { HighlightKind, TokenizeOptions } from "./highlight";
import { tokenize } from "./highlight";
import type { StyledSegment } from "./markdown";
import { parseInlineMarkdown } from "./markdown";

export interface RichSegment extends StyledSegment {
  semanticKind: HighlightKind | null;
  semanticClass: string | null;
}

/**
 * Compose inline Markdown with semantic highlighting. Markdown structure is
 * parsed first; semantic tokens then run on each formatted run, except code.
 */
export function parseRichText(text: string, options: TokenizeOptions = {}): RichSegment[] {
  const styled = parseInlineMarkdown(text);
  const out: RichSegment[] = [];
  for (const seg of styled) {
    if (seg.code || seg.mirrorId || seg.math != null) {
      out.push({ ...seg, semanticKind: null, semanticClass: null });
      continue;
    }
    const spans = tokenize(seg.text, options);
    if (spans.length === 0) {
      out.push({ ...seg, semanticKind: null, semanticClass: null });
      continue;
    }
    let pos = 0;
    for (const span of spans) {
      if (span.start > pos) {
        out.push({
          ...seg,
          text: seg.text.slice(pos, span.start),
          sourceStart: seg.sourceStart + pos,
          semanticKind: null,
          semanticClass: null,
        });
      }
      out.push({
        ...seg,
        text: seg.text.slice(span.start, span.end),
        sourceStart: seg.sourceStart + span.start,
        semanticKind: span.kind,
        semanticClass: span.className,
      });
      pos = span.end;
    }
    if (pos < seg.text.length) {
      out.push({
        ...seg,
        text: seg.text.slice(pos),
        sourceStart: seg.sourceStart + pos,
        semanticKind: null,
        semanticClass: null,
      });
    }
  }
  return out;
}
