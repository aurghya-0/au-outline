export interface OutlineRoute {
  outlineId: string;
  /** Node page id, or null for the outline root page. */
  nodeId: string | null;
}

export function outlineHash(outlineId: string): string {
  return `#/outline/${encodeURIComponent(outlineId)}`;
}

export function nodeHash(outlineId: string, nodeId: string): string {
  return `${outlineHash(outlineId)}/node/${encodeURIComponent(nodeId)}`;
}

export function parseRoute(hash: string): OutlineRoute | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw.startsWith("/")) return null;
  const parts = raw.slice(1).split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] !== "outline" || !parts[1]) return null;
  if (parts.length === 2) return { outlineId: parts[1], nodeId: null };
  if (parts.length === 4 && parts[2] === "node" && parts[3]) {
    return { outlineId: parts[1], nodeId: parts[3] };
  }
  return null;
}
