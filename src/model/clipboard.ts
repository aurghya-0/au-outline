import { mentionsToPlainText } from "./mentionText";
import type { OutlineState } from "./state";
import type { NodeId } from "./types";

export const SUBTREE_MIME = "application/x-au-outline-subtree";

export interface ClipboardNode {
  text: string;
  collapsed?: boolean;
  children: ClipboardNode[];
}

export interface SubtreePayload {
  kind: "au-outline/subtree";
  version: 1;
  nodes: ClipboardNode[];
}

export type GetText = (id: NodeId) => string;

/** Export copy with mention tokens reduced to readable `@Name` unlinked text. */
export function stripMentionLinks(nodes: readonly ClipboardNode[]): ClipboardNode[] {
  return nodes.map((node) => ({
    ...node,
    text: mentionsToPlainText(node.text),
    children: stripMentionLinks(node.children),
  }));
}

/** Build clipboard nodes for the given roots (cycle-safe, skips deleted nodes). */
export function buildClipboardNodes(
  state: OutlineState,
  ids: readonly NodeId[],
  getText: GetText,
): ClipboardNode[] {
  const seen = new Set<NodeId>();
  const build = (id: NodeId): ClipboardNode | null => {
    const node = state.nodes.get(id);
    if (!node || node.deleted || seen.has(id)) return null;
    seen.add(id);
    const children: ClipboardNode[] = [];
    for (const c of state.liveChildren(id)) {
      const child = build(c);
      if (child) children.push(child);
    }
    const out: ClipboardNode = { text: getText(id), children };
    if (node.collapsed) out.collapsed = true;
    return out;
  };
  const out: ClipboardNode[] = [];
  for (const id of ids) {
    const n = build(id);
    if (n) out.push(n);
  }
  return out;
}

export function serializeSubtree(
  state: OutlineState,
  ids: readonly NodeId[],
  getText: GetText,
): string {
  const payload: SubtreePayload = {
    kind: "au-outline/subtree",
    version: 1,
    nodes: buildClipboardNodes(state, ids, getText),
  };
  return JSON.stringify(payload);
}

const MAX_PASTE_DEPTH = 200;

/** Parse our internal subtree payload. Returns null on anything malformed. */
export function parseSubtree(json: string): ClipboardNode[] | null {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const payload = data as Partial<SubtreePayload>;
  if (payload.kind !== "au-outline/subtree" || payload.version !== 1) return null;
  return validateNodes(payload.nodes, 0);
}

function validateNodes(raw: unknown, depth: number): ClipboardNode[] | null {
  if (!Array.isArray(raw) || depth > MAX_PASTE_DEPTH) return null;
  const out: ClipboardNode[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) return null;
    const rec = item as Record<string, unknown>;
    if (typeof rec.text !== "string") return null;
    const children = validateNodes(rec.children, depth + 1);
    if (children === null) return null;
    const node: ClipboardNode = { text: rec.text, children };
    if (rec.collapsed === true) node.collapsed = true;
    out.push(node);
  }
  return out;
}

/**
 * Multi-line plain text → tree. Leading whitespace becomes depth: distinct
 * indentation widths (tab = 4 columns) map to successive levels, so 2-space and
 * 4-space lists both paste as trees. Blank lines are skipped.
 */
export function parsePlainText(text: string): ClipboardNode[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const items: { text: string; indent: number; depth: number }[] = [];
  for (const raw of lines) {
    if (raw.trim() === "") continue;
    const lead = /^[ \t]*/.exec(raw)![0];
    let indent = 0;
    for (const ch of lead) indent += ch === "\t" ? 4 : 1;
    items.push({ text: raw.slice(lead.length), indent, depth: 0 });
  }
  const indentStack: number[] = [];
  for (const it of items) {
    while (indentStack.length > 0 && indentStack[indentStack.length - 1] > it.indent) indentStack.pop();
    if (indentStack.length === 0 || indentStack[indentStack.length - 1] < it.indent) indentStack.push(it.indent);
    it.depth = indentStack.length - 1;
  }
  const roots: ClipboardNode[] = [];
  const parents: ClipboardNode[] = [];
  for (const it of items) {
    const node: ClipboardNode = { text: it.text, children: [] };
    const parent = it.depth > 0 ? parents[it.depth - 1] : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
    parents[it.depth] = node;
    parents.length = it.depth + 1;
  }
  return roots;
}

/** Nested "- " bullets; continuation lines of a multi-line node are indented. */
export function toMarkdown(nodes: readonly ClipboardNode[]): string {
  const out: string[] = [];
  const walk = (list: readonly ClipboardNode[], depth: number): void => {
    const indent = "  ".repeat(depth);
    for (const n of list) {
      const lines = mentionsToPlainText(n.text).split("\n");
      out.push(`${indent}- ${lines[0]}`);
      for (let i = 1; i < lines.length; i++) out.push(`${indent}  ${lines[i]}`);
      walk(n.children, depth + 1);
    }
  };
  walk(nodes, 0);
  return out.join("\n");
}

/** Tab-indented plain text, one node per line (embedded newlines in text kept as-is). */
export function toPlainText(nodes: readonly ClipboardNode[]): string {
  const out: string[] = [];
  const walk = (list: readonly ClipboardNode[], depth: number): void => {
    for (const n of list) {
      out.push("\t".repeat(depth) + mentionsToPlainText(n.text));
      walk(n.children, depth + 1);
    }
  };
  walk(nodes, 0);
  return out.join("\n");
}

function xmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/\r/g, "&#13;")
    .replace(/\n/g, "&#10;");
}

/** OPML 2.0 document with nested <outline text="..."> items. */
export function toOpml(nodes: readonly ClipboardNode[], title: string): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    "  <head>",
    `    <title>${xmlAttr(title)}</title>`,
    "  </head>",
    "  <body>",
  ];
  const walk = (list: readonly ClipboardNode[], indent: string): void => {
    for (const n of list) {
      const text = `text="${xmlAttr(mentionsToPlainText(n.text))}"`;
      if (n.children.length === 0) {
        lines.push(`${indent}<outline ${text}/>`);
      } else {
        lines.push(`${indent}<outline ${text}>`);
        walk(n.children, indent + "  ");
        lines.push(`${indent}</outline>`);
      }
    }
  };
  walk(nodes, "    ");
  lines.push("  </body>", "</opml>");
  return lines.join("\n") + "\n";
}
