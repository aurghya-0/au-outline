import type { ClipboardNode } from "./clipboard";

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_NODES = 100_000;
export const MAX_IMPORT_DEPTH = 200;

export type ImportFormat = "markdown" | "opml";

function guardSource(source: string): void {
  if (source.length > MAX_IMPORT_BYTES) {
    throw new Error(`import file is too large (limit ${MAX_IMPORT_BYTES} characters)`);
  }
}

function newNode(text: string): ClipboardNode {
  return { text, children: [] };
}

function indentWidth(lead: string): number {
  let width = 0;
  for (const ch of lead) width += ch === "\t" ? 4 : 1;
  return width;
}

export function detectImportFormat(fileName: string): ImportFormat {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".opml") || lower.endsWith(".xml")) return "opml";
  return "markdown";
}

export function parseImport(source: string, format: ImportFormat): ClipboardNode[] {
  return format === "opml" ? parseOpmlOutline(source) : parseMarkdownOutline(source);
}

/**
 * Markdown headings and bullet/numbered lists → outline tree.
 * Headings nest by level; list items nest by indentation and attach to the
 * active heading. Exported multi-line rows (indented continuation) round-trip.
 */
export function parseMarkdownOutline(source: string): ClipboardNode[] {
  guardSource(source);
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const roots: ClipboardNode[] = [];
  const headingStack: { level: number; node: ClipboardNode }[] = [];
  const listStack: { indent: number; node: ClipboardNode }[] = [];
  let currentItem: { indent: number; node: ClipboardNode } | null = null;
  let nodeCount = 0;

  const countNode = (): void => {
    nodeCount++;
    if (nodeCount > MAX_IMPORT_NODES) {
      throw new Error(`outline has too many items (limit ${MAX_IMPORT_NODES})`);
    }
  };
  const checkDepth = (depth: number): void => {
    if (depth > MAX_IMPORT_DEPTH) {
      throw new Error(`outline is too deeply nested (limit ${MAX_IMPORT_DEPTH})`);
    }
  };

  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\s+$/, "");
    if (line.trim() === "") continue;

    const heading = /^(#{1,6})[ \t]+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const title = heading[2]!.trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1]!.level >= level) {
        headingStack.pop();
      }
      countNode();
      checkDepth(headingStack.length);
      const node = newNode(title);
      const parent = headingStack[headingStack.length - 1]?.node;
      if (parent) parent.children.push(node);
      else roots.push(node);
      headingStack.push({ level, node });
      listStack.length = 0;
      currentItem = null;
      continue;
    }

    const listItem = /^([ \t]*)([-*+]|\d+[.)])[ \t]+(.*)$/.exec(line);
    if (listItem) {
      const indent = indentWidth(listItem[1]!);
      const itemText = listItem[3]!.trim();
      while (listStack.length > 0 && listStack[listStack.length - 1]!.indent >= indent) {
        listStack.pop();
      }
      countNode();
      const depth = headingStack.length + listStack.length;
      checkDepth(depth);
      const node = newNode(itemText);
      const parent = listStack[listStack.length - 1]?.node ?? headingStack[headingStack.length - 1]?.node;
      if (parent) parent.children.push(node);
      else roots.push(node);
      listStack.push({ indent, node });
      currentItem = { indent, node };
      continue;
    }

    const leadMatch = /^([ \t]*)/.exec(line)!;
    const lead = leadMatch[1]!;
    const indent = indentWidth(lead);
    currentItem = currentItem && currentItem.indent < indent ? currentItem : null;
    if (currentItem) {
      currentItem.node.text += `\n${line.trim()}`;
      continue;
    }
    // Plain paragraph line outside a list/heading becomes a top-level row.
    countNode();
    checkDepth(headingStack.length);
    const node = newNode(line.trim());
    const parent = headingStack[headingStack.length - 1]?.node;
    if (parent) parent.children.push(node);
    else roots.push(node);
    currentItem = null;
    listStack.length = 0;
  }
  return roots;
}

function unescapeXml(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (full, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    return full;
  });
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    const name = match[1]!.toLowerCase();
    attrs[name] = unescapeXml(match[2] ?? match[3] ?? "");
  }
  return attrs;
}

/** OPML 2.0 `<outline text="...">` tree → outline tree. */
export function parseOpmlOutline(source: string): ClipboardNode[] {
  guardSource(source);
  const text = source.replace(/^\uFEFF/, "").replace(/<!--[\s\S]*?-->/g, "");
  const roots: ClipboardNode[] = [];
  const stack: ClipboardNode[] = [];
  const re = /<\s*outline\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)\s*>|<\s*\/\s*outline\s*>/gi;
  let nodeCount = 0;
  let match: RegExpExecArray | null;
  let sawOutline = false;

  while ((match = re.exec(text)) !== null) {
    const full = match[0]!;
    if (/^<\s*\//.test(full)) {
      if (stack.length === 0) throw new Error("invalid OPML: unexpected </outline>");
      stack.pop();
      continue;
    }
    sawOutline = true;
    const attrs = parseAttributes(match[1] ?? "");
    const label = attrs.text ?? attrs.title ?? "";
    nodeCount++;
    if (nodeCount > MAX_IMPORT_NODES) {
      throw new Error(`outline has too many items (limit ${MAX_IMPORT_NODES})`);
    }
    const node = newNode(label);
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else roots.push(node);
    const selfClosing = match[2] === "/";
    if (!selfClosing) {
      if (stack.length >= MAX_IMPORT_DEPTH) {
        throw new Error(`outline is too deeply nested (limit ${MAX_IMPORT_DEPTH})`);
      }
      stack.push(node);
    }
  }
  if (!sawOutline) throw new Error("no OPML outline items found");
  if (stack.length > 0) throw new Error("invalid OPML: unclosed <outline>");
  return roots;
}
