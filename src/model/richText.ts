import type { HighlightKind, TokenizeOptions } from "./highlight";
import { tokenize } from "./highlight";
import type { StyledSegment } from "./markdown";
import { parseInlineMarkdown } from "./markdown";
import { parseTags } from "./tags";

export interface RichSegment extends StyledSegment {
  semanticKind: HighlightKind | null;
  semanticClass: string | null;
  /** Lower-cased tag name when this segment is an inline `#tag` token. */
  tag: string | null;
}

/**
 * Compose inline Markdown with semantic highlighting and `#tag` tokens.
 * Markdown structure is parsed first; tags are split out before semantic tokens
 * so `#today` is a tag rather than a date, and code/math stay literal.
 */
export function parseRichText(text: string, options: TokenizeOptions = {}): RichSegment[] {
  const styled = parseInlineMarkdown(text);
  const out: RichSegment[] = [];
  for (const seg of styled) {
    if (seg.code || seg.mirrorId || seg.math != null || seg.mentionId) {
      out.push({ ...seg, semanticKind: null, semanticClass: null, tag: null });
      continue;
    }
    const pushPlain = (chunk: string, offset: number) => {
      if (chunk.length === 0) return;
      const spans = tokenize(chunk, options);
      let pos = 0;
      for (const span of spans) {
        if (span.start > pos) {
          out.push({
            ...seg,
            text: chunk.slice(pos, span.start),
            sourceStart: seg.sourceStart + offset + pos,
            semanticKind: null,
            semanticClass: null,
            tag: null,
          });
        }
        out.push({
          ...seg,
          text: chunk.slice(span.start, span.end),
          sourceStart: seg.sourceStart + offset + span.start,
          semanticKind: span.kind,
          semanticClass: span.className,
          tag: null,
        });
        pos = span.end;
      }
      if (pos < chunk.length) {
        out.push({
          ...seg,
          text: chunk.slice(pos),
          sourceStart: seg.sourceStart + offset + pos,
          semanticKind: null,
          semanticClass: null,
          tag: null,
        });
      }
    };
    const tags = parseTags(seg.text);
    if (tags.length === 0) {
      pushPlain(seg.text, 0);
      continue;
    }
    let cursor = 0;
    for (const tag of tags) {
      if (tag.start > cursor) pushPlain(seg.text.slice(cursor, tag.start), cursor);
      out.push({
        ...seg,
        text: seg.text.slice(tag.start, tag.end),
        sourceStart: seg.sourceStart + tag.start,
        semanticKind: null,
        semanticClass: null,
        tag: tag.tag,
      });
      cursor = tag.end;
    }
    if (cursor < seg.text.length) pushPlain(seg.text.slice(cursor), cursor);
  }
  return out;
}
