import { useMemo, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import type { HighlightKind } from "../model/highlight";
import { parseRichText } from "../model/richText";
import { openExternalUrl } from "../openUrl";
import { usePeopleUi } from "../people/context";
import { MathJax } from "./MathJax";

const noopSubscribe = () => () => {};
const zeroRevision = () => 0;

function MentionChip({ personId, fallbackName }: { personId: string; fallbackName: string }) {
  const people = usePeopleUi();
  const manager = people?.manager ?? null;
  useSyncExternalStore(
    manager ? manager.subscribe : noopSubscribe,
    manager ? manager.getRevision : zeroRevision,
  );
  const person = manager?.getPerson(personId) ?? null;
  const name = person?.name ?? fallbackName;
  const label = `@${name}`;
  if (!people) return <span className="mention-ref is-static">{label}</span>;
  return (
    <button
      type="button"
      className={`mention-ref${person ? "" : " is-unlinked"}`}
      data-mention-id={personId}
      title={person ? `Open profile: ${name}` : name}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        people.onOpenMention(personId, fallbackName);
      }}
    >
      {label}
    </button>
  );
}

export interface RichTokenClick {
  kind: HighlightKind;
  /** Offsets in the original row text. */
  start: number;
  end: number;
  text: string;
}

export interface MirrorTarget {
  text: string;
  live: boolean;
}

interface RichTextProps {
  text: string;
  /** Offset of `text` within the stored node text (e.g. after a checkbox prefix). */
  sourceOffset?: number;
  onTokenClick?: (token: RichTokenClick) => void;
  onMirrorClick?: (id: string) => void;
  onTagClick?: (tag: string) => void;
  resolveMirror?: (id: string) => MirrorTarget | null;
}

export function RichText({ text, sourceOffset = 0, onTokenClick, onMirrorClick, onTagClick, resolveMirror }: RichTextProps) {
  const segments = useMemo(() => parseRichText(text), [text]);
  return (
    <>
      {segments.map((seg, index) => {
        let node: ReactNode = seg.text;
        if (seg.math != null) {
          node = <MathJax source={seg.math} display={seg.mathDisplay === true} raw={seg.text} />;
        } else if (seg.mentionId) {
          node = <MentionChip personId={seg.mentionId} fallbackName={seg.mentionName ?? seg.text.slice(1)} />;
        } else if (seg.mirrorId) {
          const id = seg.mirrorId;
          const resolved = resolveMirror?.(id) ?? null;
          const display = seg.mirrorAlias ?? (resolved?.live ? resolved.text : "missing reference");
          node = (
            <button
              type="button"
              className={`mirror-ref${resolved?.live ? "" : " missing"}`}
              title={resolved?.live ? `Go to: ${resolved.text}` : `Missing node: ${id}`}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onMirrorClick?.(id);
              }}
            >
              {display}
            </button>
          );
        } else if (seg.tag && !seg.link) {
          const tag = seg.tag;
          node = onTagClick ? (
            <button
              type="button"
              className="tag-ref"
              title={`Filter by #${tag}`}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onTagClick(tag);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  e.stopPropagation();
                  onTagClick(tag);
                }
              }}
            >
              {seg.text}
            </button>
          ) : (
            <span className="tag-ref">{seg.text}</span>
          );
        } else if (seg.semanticClass && seg.semanticKind) {
          const kind = seg.semanticKind;
          const token = {
            kind,
            start: sourceOffset + seg.sourceStart,
            end: sourceOffset + seg.sourceStart + seg.text.length,
            text: seg.text,
          };
          node = onTokenClick ? (
            <span
              className={`${seg.semanticClass} tok-clickable`}
              role="button"
              tabIndex={0}
              title={`Edit ${kind}: ${seg.text}`}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onTokenClick(token);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  e.stopPropagation();
                  onTokenClick(token);
                }
              }}
            >
              {seg.text}
            </span>
          ) : (
            <span className={seg.semanticClass}>{seg.text}</span>
          );
        }
        if (seg.code) node = <code className="md-code">{node}</code>;
        if (seg.strike) node = <s>{node}</s>;
        if (seg.italic) node = <em>{node}</em>;
        if (seg.bold) node = <strong>{node}</strong>;
        if (seg.link) {
          const href = seg.link;
          node = (
            <a
              className="md-link"
              href={href}
              title={href}
              rel="noopener noreferrer"
              target="_blank"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void openExternalUrl(href);
              }}
            >
              {node}
            </a>
          );
        }
        return <span key={`${index}:${seg.sourceStart}`}>{node}</span>;
      })}
    </>
  );
}
