import { parseInlineMarkdown } from "./markdown";

export interface MentionOccurrence {
  start: number;
  end: number;
  personId: string;
  fallbackName: string;
}

/** Mentions that are actually rendered (not inside code, math or links). */
export function findMentions(text: string): MentionOccurrence[] {
  const out: MentionOccurrence[] = [];
  for (const seg of parseInlineMarkdown(text)) {
    if (!seg.mentionId) continue;
    out.push({
      start: seg.sourceStart,
      end: seg.sourceEnd ?? seg.sourceStart + seg.text.length,
      personId: seg.mentionId,
      fallbackName: seg.mentionName ?? "",
    });
  }
  return out;
}

/** Readable plain text for exports/clipboard: `@[Name](au-person:id)` → `@Name`. */
export function mentionsToPlainText(text: string): string {
  const mentions = findMentions(text);
  if (mentions.length === 0) return text;
  let out = "";
  let pos = 0;
  for (const mention of mentions) {
    if (mention.start < pos) continue;
    out += text.slice(pos, mention.start) + `@${mention.fallbackName}`;
    pos = mention.end;
  }
  return out + text.slice(pos);
}

/**
 * Find a normal text query in mentions-aware text. The first pass preserves raw
 * offsets; the fallback maps a match in `@Display Name` text back to raw text so
 * searching "@Alice" works too.
 */
export function findSearchMatch(
  raw: string,
  needleLower: string,
): { index: number; length: number } | null {
  if (needleLower.length === 0) return null;
  const direct = raw.toLowerCase().indexOf(needleLower);
  if (direct >= 0) return { index: direct, length: needleLower.length };
  if (!raw.includes("@[")) return null;
  const mentions = findMentions(raw);
  if (mentions.length === 0) return null;
  const plain = mentionsToPlainText(raw).toLowerCase();
  const plainIndex = plain.indexOf(needleLower);
  if (plainIndex < 0) return null;
  // Find the raw span whose plain form overlaps plainIndex.
  let plainPos = 0;
  let rawPos = 0;
  let mapped = plainIndex;
  for (const mention of mentions) {
    const gap = mention.start - rawPos;
    if (plainIndex < plainPos + gap) {
      mapped = rawPos + (plainIndex - plainPos);
      return { index: mapped, length: Math.min(needleLower.length, mention.start - mapped) };
    }
    plainPos += gap;
    rawPos = mention.start;
    const rendered = `@${mention.fallbackName}`.toLowerCase();
    if (plainIndex < plainPos + rendered.length) {
      const inside = plainIndex - plainPos;
      return {
        index: mention.start,
        length: Math.min(rendered.length - inside, mention.end - mention.start),
      };
    }
    plainPos += rendered.length;
    rawPos = mention.end;
  }
  mapped = Math.min(raw.length, rawPos + (plainIndex - plainPos));
  return { index: mapped, length: Math.min(needleLower.length, raw.length - mapped) };
}
