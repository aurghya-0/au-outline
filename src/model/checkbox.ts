/**
 * Markdown task checkboxes live in node text as a leading `[ ]` / `[x]` marker.
 * Keeping them in plain text preserves CRDT sync, undo, history, search and MCP
 * text tools; rendering and clicks only translate the marker.
 */

export interface CheckboxPrefix {
  checked: boolean;
  /** Start of the three-character marker (`[ ]` / `[x]`). */
  markerStart: number;
  markerEnd: number;
  /** Start of the visible body after the marker/separator whitespace. */
  bodyStart: number;
  body: string;
}

const CHECKBOX_RE = /^([ \t]*)(?:[-*+][ \t]+)?\[([ xX])\](?=[ \t]|$)/;

export function parseCheckboxPrefix(text: string): CheckboxPrefix | null {
  const match = CHECKBOX_RE.exec(text);
  if (!match) return null;
  const markerStart = match[0].lastIndexOf("[");
  const markerEnd = markerStart + 3;
  let bodyStart = markerEnd;
  while (bodyStart < text.length && (text[bodyStart] === " " || text[bodyStart] === "\t")) bodyStart++;
  return {
    checked: match[2]!.toLowerCase() === "x",
    markerStart,
    markerEnd,
    bodyStart,
    body: text.slice(bodyStart),
  };
}

/** Split leading checkbox prefix from the editable body. */
export function splitCheckboxText(text: string): {
  prefix: string;
  body: string;
  checkbox: CheckboxPrefix | null;
} {
  const checkbox = parseCheckboxPrefix(text);
  return checkbox
    ? { prefix: text.slice(0, checkbox.bodyStart), body: checkbox.body, checkbox }
    : { prefix: "", body: text, checkbox: null };
}

/** Toggle a row's checkbox, or prefix an unchecked marker when it has none yet. */
export function toggleCheckboxText(text: string): { text: string; checked: boolean } {
  const prefix = parseCheckboxPrefix(text);
  if (!prefix) return { text: text.length > 0 ? `[ ] ${text}` : "[ ] ", checked: false };
  const checked = !prefix.checked;
  const marker = checked ? "[x]" : "[ ]";
  return {
    text: `${text.slice(0, prefix.markerStart)}${marker}${text.slice(prefix.markerEnd)}`,
    checked,
  };
}
