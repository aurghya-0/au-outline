import { parseHorizonStatus, parseProgressStatus } from "./model/status";
import type { HorizonStatus, ProgressStatus } from "./model/status";
import type { NodeId } from "./model/types";
import type { OutlineStore } from "./store/outlineStore";

const MAX_PUBLIC_SHARE_ROWS = 100_000;
const MAX_PUBLIC_SHARE_DEPTH = 200;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

export interface PublicShareRoot {
  id: NodeId;
  text: string;
  progress: ProgressStatus | null;
  horizon: HorizonStatus | null;
}

export interface PublicShareRow extends PublicShareRoot {
  depth: number;
}

export interface PublicShareSnapshot {
  version: 1;
  outlineTitle: string;
  root: PublicShareRoot;
  rows: PublicShareRow[];
}

export class PublicShareNotFoundError extends Error {}

/** Snapshot only the shared node and its descendants, never the rest of the outline. */
export function buildPublicShareSnapshot(
  store: OutlineStore,
  nodeId: NodeId,
): PublicShareSnapshot | null {
  const node = store.state.liveNode(nodeId);
  if (!node) return null;
  const rows: PublicShareRow[] = [];
  const seen = new Set<NodeId>([nodeId]);
  const walk = (parentId: NodeId, depth: number): void => {
    if (depth > MAX_PUBLIC_SHARE_DEPTH) return;
    for (const childId of store.state.liveChildren(parentId)) {
      if (seen.has(childId)) continue;
      seen.add(childId);
      rows.push({
        id: childId,
        depth,
        text: store.getText(childId),
        progress: store.progressOf(childId),
        horizon: store.horizonOf(childId),
      });
      if (rows.length >= MAX_PUBLIC_SHARE_ROWS) return;
      walk(childId, depth + 1);
      if (rows.length >= MAX_PUBLIC_SHARE_ROWS) return;
    }
  };
  walk(nodeId, 0);
  return {
    version: 1,
    outlineTitle: store.title(),
    root: {
      id: nodeId,
      text: store.getText(nodeId),
      progress: store.progressOf(nodeId),
      horizon: store.horizonOf(nodeId),
    },
    rows,
  };
}

function parseStatusFields(raw: Record<string, unknown>): {
  progress: ProgressStatus | null;
  horizon: HorizonStatus | null;
} | null {
  const progress = raw.progress === null ? null : parseProgressStatus(raw.progress);
  const horizon = raw.horizon === null ? null : parseHorizonStatus(raw.horizon);
  if (raw.progress !== null && progress === null) return null;
  if (raw.horizon !== null && horizon === null) return null;
  return { progress, horizon };
}

/** Validate a remotely fetched snapshot before rendering untrusted public content. */
export function parsePublicShareSnapshot(raw: unknown): PublicShareSnapshot | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  if (data.version !== 1 || typeof data.outlineTitle !== "string") return null;
  if (!Array.isArray(data.rows)) return null;
  const rootRaw = data.root;
  if (typeof rootRaw !== "object" || rootRaw === null || Array.isArray(rootRaw)) return null;
  const rootFields = rootRaw as Record<string, unknown>;
  if (
    typeof rootFields.id !== "string" ||
    rootFields.id.length === 0 ||
    typeof rootFields.text !== "string"
  ) {
    return null;
  }
  const rootStatus = parseStatusFields(rootFields);
  if (!rootStatus) return null;
  if (data.rows.length > MAX_PUBLIC_SHARE_ROWS) return null;
  const rows: PublicShareRow[] = [];
  for (const item of data.rows) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    if (
      typeof row.id !== "string" ||
      row.id.length === 0 ||
      typeof row.text !== "string" ||
      typeof row.depth !== "number" ||
      !Number.isInteger(row.depth) ||
      row.depth < 0 ||
      row.depth > MAX_PUBLIC_SHARE_DEPTH
    ) {
      return null;
    }
    const status = parseStatusFields(row);
    if (!status) return null;
    rows.push({
      id: row.id,
      depth: row.depth,
      text: row.text,
      progress: status.progress,
      horizon: status.horizon,
    });
  }
  return {
    version: 1,
    outlineTitle: data.outlineTitle,
    root: {
      id: rootFields.id,
      text: rootFields.text,
      progress: rootStatus.progress,
      horizon: rootStatus.horizon,
    },
    rows,
  };
}

export function parsePublicSharePath(pathname: string): string | null {
  const match = /^\/share\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  let token: string;
  try {
    token = decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
  return TOKEN_RE.test(token) ? token : null;
}

export function publicShareUrl(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/share/${encodeURIComponent(token)}`;
}

export async function fetchPublicShareSnapshot(
  baseUrl: string,
  token: string,
): Promise<PublicShareSnapshot> {
  const url = `${baseUrl.replace(/\/+$/, "")}/api/public/shares/${encodeURIComponent(token)}`;
  const res = await fetch(url, { cache: "no-store", credentials: "omit" });
  if (res.status === 404) throw new PublicShareNotFoundError("share not found");
  if (!res.ok) throw new Error(`failed to load shared page (HTTP ${res.status})`);
  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    throw new Error("the shared page response was not valid JSON");
  }
  const snapshot = parsePublicShareSnapshot(raw);
  if (!snapshot) throw new Error("the shared page data is invalid");
  return snapshot;
}
