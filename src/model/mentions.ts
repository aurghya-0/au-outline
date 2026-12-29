export const MENTION_SCHEME = "au-person:";

/** Stable opaque person id: random, URL-safe, never a contact field. */
export const PERSON_ID_RE = /^p_[A-Za-z0-9_-]{16,64}$/;
const MENTION_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
const LEFT_BLOCK_RE = /[A-Za-z0-9._%+\-@]/;

export function newPersonId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const encoded = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `p_${encoded}`;
}

/** Fallback names are single-line and escaped so brackets/backslashes round-trip. */
export function normalizeMentionName(name: string): string {
  return name.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
}

export function escapeMentionName(name: string): string {
  return normalizeMentionName(name)
    .replace(/\\/g, "\\\\")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

export function unescapeMentionName(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch !== "\\" || i + 1 >= raw.length) {
      out += ch;
      continue;
    }
    const next = raw[i + 1]!;
    if (next === "\\" || next === "[" || next === "]") {
      out += next;
      i++;
    } else {
      out += ch;
    }
  }
  return out;
}

/** `@[Escaped Display Name](au-person:p_opaqueId)` */
export function encodeMention(personId: string, displayName: string): string {
  if (!MENTION_ID_RE.test(personId)) throw new Error("invalid person id");
  return `@[${escapeMentionName(displayName)}](${MENTION_SCHEME}${personId})`;
}

export interface ParsedMention {
  start: number;
  end: number;
  personId: string;
  fallbackName: string;
}

export interface MentionMatch extends ParsedMention {
  consumed: number;
}

/**
 * Read a mention at `start` (must be `@`). Requires a non-email left boundary,
 * an escaped display-name label, and a validated opaque id. Code/math/link
 * exclusion is handled by the Markdown parser before this is called.
 */
export function readMentionAt(
  text: string,
  start: number,
  end: number = text.length,
): MentionMatch | null {
  if (text[start] !== "@" || text[start + 1] !== "[") return null;
  if (start > 0 && LEFT_BLOCK_RE.test(text[start - 1]!)) return null;
  let i = start + 2;
  let rawName = "";
  let closed = false;
  while (i < end) {
    const ch = text[i]!;
    if (ch === "\\" && i + 1 < end) {
      rawName += ch + text[i + 1]!;
      i += 2;
      continue;
    }
    if (ch === "[") return null;
    if (ch === "]") {
      closed = true;
      i++;
      break;
    }
    rawName += ch;
    i++;
    if (rawName.length > 400) return null;
  }
  if (!closed || text[i] !== "(") return null;
  i++;
  if (!text.startsWith(MENTION_SCHEME, i)) return null;
  i += MENTION_SCHEME.length;
  const idStart = i;
  while (i < end && text[i] !== ")") {
    if (!/[A-Za-z0-9_-]/.test(text[i]!)) return null;
    i++;
  }
  if (i >= end || text[i] !== ")") return null;
  const personId = text.slice(idStart, i);
  if (!MENTION_ID_RE.test(personId)) return null;
  const fallbackName = unescapeMentionName(rawName);
  if (fallbackName.length === 0) return null;
  return {
    start,
    end: i + 1,
    consumed: i + 1 - start,
    personId,
    fallbackName,
  };
}
