export interface NodeRefSpan {
  id: string;
  alias: string | null;
  start: number;
  end: number;
}

export const NODE_REF_RE = /\(\(([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?:\|([^()\n]*))?\)\)/g;

/** Inline mirror references: `((nodeId))` or `((nodeId|alias))`. */
export function parseNodeRefs(text: string): NodeRefSpan[] {
  const out: NodeRefSpan[] = [];
  NODE_REF_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NODE_REF_RE.exec(text)) !== null) {
    out.push({
      id: match[1]!,
      alias: match[2] === undefined || match[2] === "" ? null : match[2],
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return out;
}

export function referencesNode(text: string, id: string): boolean {
  for (const ref of parseNodeRefs(text)) {
    if (ref.id === id) return true;
  }
  return false;
}

export function nodeRefText(id: string, alias?: string | null): string {
  return alias ? `((${id}|${alias}))` : `((${id}))`;
}
