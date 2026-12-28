export interface TagSpan {
  tag: string;
  start: number;
  end: number;
}

const RESERVED: Record<string, true> = { todo: true, doing: true, done: true };
const TAG_RE = /(^|[\s(\[{"'])#([\p{L}_][\p{L}\p{N}_-]*)/gu;

/** Inline #tag tokens: word-boundary `#`, unicode letters/numbers, `-`/`_`; status words excluded. */
export function parseTags(text: string): TagSpan[] {
  const out: TagSpan[] = [];
  TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TAG_RE.exec(text)) !== null) {
    const leading = match[1] ?? "";
    const tag = match[2]!.toLowerCase();
    if (RESERVED[tag] !== true) {
      const start = match.index + leading.length;
      out.push({ tag, start, end: start + 1 + match[2]!.length });
    }
  }
  return out;
}

export function hasTag(text: string, tag: string): boolean {
  const wanted = tag.trim().replace(/^#/, "").toLowerCase();
  if (wanted.length === 0) return false;
  return parseTags(text).some((t) => t.tag === wanted);
}
