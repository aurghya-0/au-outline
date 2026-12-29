import { useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { LivePeer } from "../sync/live";

interface CursorRect {
  key: string;
  kind: "caret" | "selection";
  left: number;
  top: number;
  width: number;
  height: number;
  color: number;
}

function clampOffset(value: number, max: number): number {
  return Math.max(0, Math.min(max, value));
}

function peerColorStyle(color: number): CSSProperties {
  const index = ((Math.floor(color) % 6) + 6) % 6;
  return { "--peer-color": `var(--presence-${index})` } as CSSProperties;
}

function collectTextNodes(root: HTMLElement, exclude: HTMLElement | null): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (!exclude || !exclude.contains(node)) {
      const text = node.textContent ?? "";
      if (text.length > 0) out.push(node as Text);
    }
    node = walker.nextNode();
  }
  return out;
}

function pointAt(
  nodes: Text[],
  rawOffset: number,
): { node: Text; offset: number } | null {
  if (nodes.length === 0) return null;
  let remaining = clampOffset(rawOffset, nodes.reduce((sum, n) => sum + (n.textContent?.length ?? 0), 0));
  for (const node of nodes) {
    const length = node.textContent?.length ?? 0;
    if (remaining <= length) return { node, offset: remaining };
    remaining -= length;
  }
  const last = nodes[nodes.length - 1]!;
  return { node: last, offset: last.textContent?.length ?? 0 };
}

function caretRectFor(nodes: Text[], rawOffset: number, container: DOMRect): CursorRect | null {
  const total = nodes.reduce((sum, n) => sum + (n.textContent?.length ?? 0), 0);
  if (total === 0) return null;
  const offset = clampOffset(rawOffset, total);
  const range = document.createRange();
  if (offset < total) {
    const start = pointAt(nodes, offset);
    const end = pointAt(nodes, offset + 1);
    if (!start || !end) return null;
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    const rects = range.getClientRects();
    const rect = rects[0] ?? range.getBoundingClientRect();
    return {
      key: "",
      kind: "caret",
      left: rect.left - container.left,
      top: rect.top - container.top,
      width: 2,
      height: rect.height,
      color: 0,
    };
  }
  const start = pointAt(nodes, total - 1);
  const end = pointAt(nodes, total);
  if (!start || !end) return null;
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const rects = range.getClientRects();
  const rect = rects[rects.length - 1] ?? range.getBoundingClientRect();
  return {
    key: "",
    kind: "caret",
    left: rect.right - container.left - 1,
    top: rect.top - container.top,
    width: 2,
    height: rect.height,
    color: 0,
  };
}

function selectionRectsFor(
  nodes: Text[],
  startOffset: number,
  endOffset: number,
  container: DOMRect,
): CursorRect[] {
  const total = nodes.reduce((sum, n) => sum + (n.textContent?.length ?? 0), 0);
  const start = pointAt(nodes, clampOffset(Math.min(startOffset, endOffset), total));
  const end = pointAt(nodes, clampOffset(Math.max(startOffset, endOffset), total));
  if (!start || !end) return [];
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return [...range.getClientRects()]
    .filter((rect) => rect.width > 0 && rect.height > 0)
    .map((rect) => ({
      key: "",
      kind: "selection" as const,
      left: rect.left - container.left,
      top: rect.top - container.top,
      width: rect.width,
      height: rect.height,
      color: 0,
    }));
}

/**
 * Range-based remote carets/selections rendered over an idle row's real DOM text.
 * Must be placed inside the `.row-text-body` container (position: relative).
 */
export function RemoteCursorOverlay({
  peers,
  prefixLength,
}: {
  peers: LivePeer[];
  prefixLength: number;
}) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const [rects, setRects] = useState<CursorRect[]>([]);
  const signature = peers
    .map((p) => `${p.clientId}:${p.color}:${p.anchor}:${p.focus}`)
    .join("|");

  useLayoutEffect(() => {
    const layer = layerRef.current;
    const container = layer?.parentElement;
    if (!layer || !container) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const nodes = collectTextNodes(container, layer);
      const bounds = container.getBoundingClientRect();
      const next: CursorRect[] = [];
      for (const peer of peers) {
        const a = peer.anchor - prefixLength;
        const b = peer.focus - prefixLength;
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        if (hi > lo) {
          const selection = selectionRectsFor(nodes, lo, hi, bounds);
          for (const rect of selection) next.push({ ...rect, key: `${peer.clientId}:sel`, color: peer.color });
        }
        const caret = caretRectFor(nodes, b, bounds);
        if (caret) next.push({ ...caret, key: `${peer.clientId}:caret`, color: peer.color });
      }
      setRects((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    const schedule = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    measure();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    observer?.observe(container);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
    };
    // peers changes are tracked through signature; using the array would remeasure every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, prefixLength]);

  return (
    <div ref={layerRef} className="remote-cursor-layer" data-presence-overlay aria-hidden="true">
      {rects.map((rect, index) => (
        <span
          key={`${rect.key}:${index}`}
          className={rect.kind === "caret" ? "remote-caret-rect" : "remote-selection-rect"}
          style={{
            ...peerColorStyle(rect.color),
            left: `${rect.left}px`,
            top: `${rect.top}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`,
          }}
        />
      ))}
    </div>
  );
}

function mirrorText(
  text: string,
  peer: LivePeer,
  prefixLength: number,
): { selection: [number, number]; caret: number } {
  const a = clampOffset(Math.min(peer.anchor, peer.focus) - prefixLength, text.length);
  const b = clampOffset(Math.max(peer.anchor, peer.focus) - prefixLength, text.length);
  const focus = clampOffset(peer.focus - prefixLength, text.length);
  return { selection: [a, b], caret: focus };
}

/** Mirror-based remote carets/selections for the focused textarea. */
export function RemoteEditorCursors({
  text,
  prefixLength,
  peers,
}: {
  text: string;
  prefixLength: number;
  peers: LivePeer[];
}) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const layer = layerRef.current;
    const ta = layer?.parentElement?.querySelector<HTMLTextAreaElement>(".row-textarea");
    if (!layer || !ta) return;
    const apply = () => {
      const cs = getComputedStyle(ta);
      layer.style.left = `${ta.offsetLeft}px`;
      layer.style.top = `${ta.offsetTop}px`;
      layer.style.width = `${ta.clientWidth}px`;
      layer.style.height = `${ta.clientHeight}px`;
      layer.style.fontFamily = cs.fontFamily;
      layer.style.fontSize = cs.fontSize;
      layer.style.fontWeight = cs.fontWeight;
      layer.style.lineHeight = cs.lineHeight;
      layer.style.letterSpacing = cs.letterSpacing;
      layer.style.padding = cs.padding;
      layer.style.whiteSpace = cs.whiteSpace;
      layer.style.overflowWrap = cs.overflowWrap;
    };
    apply();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(apply) : null;
    observer?.observe(ta);
    return () => observer?.disconnect();
  }, [text, peers]);

  return (
    <div ref={layerRef} className="remote-editor-layer" data-presence-overlay aria-hidden="true">
      {peers.map((peer) => {
        const { selection, caret } = mirrorText(text, peer, prefixLength);
        const [selStart, selEnd] = selection;
        const cuts = [...new Set([0, selStart, selEnd, caret, text.length])].sort((x, y) => x - y);
        const parts = [];
        for (let i = 0; i < cuts.length; i++) {
          const start = cuts[i]!;
          const end = cuts[i + 1];
          if (start === caret) {
            parts.push(
              <span key={`c:${i}`} className="remote-caret-inline" style={peerColorStyle(peer.color)} />,
            );
          }
          if (end === undefined) break;
          if (end === start) continue;
          const segment = text.slice(start, end);
          const selected = selEnd > selStart && start >= selStart && end <= selEnd;
          if (selected) {
            parts.push(
              <span
                key={`s:${i}`}
                className="remote-selection-inline"
                style={peerColorStyle(peer.color)}
              >
                {segment}
              </span>,
            );
          } else {
            parts.push(<span key={`t:${i}`}>{segment}</span>);
          }
        }
        if (caret === text.length) {
          parts.push(
            <span key="c:end" className="remote-caret-inline" style={peerColorStyle(peer.color)} />,
          );
        }
        return (
          <div key={peer.clientId} className="remote-mirror-line">
            {parts}
          </div>
        );
      })}
    </div>
  );
}

export function peerBadgeStyle(color: number): CSSProperties {
  return peerColorStyle(color);
}
