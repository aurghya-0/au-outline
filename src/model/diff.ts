export interface TextEdit {
  /** UTF-16 offset (same units as LoroText / textarea selectionStart). */
  index: number;
  deleteCount: number;
  insert: string;
}

export function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

export function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Pull an offset back so it never lands between a high and low surrogate. */
export function clampOffset(text: string, offset: number): number {
  const o = Math.max(0, Math.min(offset, text.length));
  if (o > 0 && o < text.length && isHighSurrogate(text.charCodeAt(o - 1)) && isLowSurrogate(text.charCodeAt(o))) {
    return o - 1;
  }
  return o;
}

/**
 * Minimal single splice turning oldText into newText, in UTF-16 units.
 * Returns null when equal. Never splits a surrogate pair.
 */
export function diffText(oldText: string, newText: string): TextEdit | null {
  if (oldText === newText) return null;
  const minLen = Math.min(oldText.length, newText.length);
  let start = 0;
  while (start < minLen && oldText.charCodeAt(start) === newText.charCodeAt(start)) start++;
  if (start > 0 && isHighSurrogate(oldText.charCodeAt(start - 1))) start--;
  let endOld = oldText.length;
  let endNew = newText.length;
  while (
    endOld > start &&
    endNew > start &&
    oldText.charCodeAt(endOld - 1) === newText.charCodeAt(endNew - 1)
  ) {
    endOld--;
    endNew--;
  }
  if (endOld > start && endOld < oldText.length && isLowSurrogate(oldText.charCodeAt(endOld))) {
    endOld++;
    endNew++;
  }
  return { index: start, deleteCount: endOld - start, insert: newText.slice(start, endNew) };
}
