import type { ReactNode } from "react";

export type IconName =
  | "chevronRight"
  | "chevronDown"
  | "grip"
  | "plus"
  | "close"
  | "sun"
  | "moon"
  | "help"
  | "search"
  | "history"
  | "settings"
  | "sync"
  | "menu"
  | "more"
  | "arrowLeft"
  | "arrowRight"
  | "arrowUp"
  | "arrowDown"
  | "trash"
  | "users"
  | "cloudCheck";

const CONTENT: Record<IconName, ReactNode> = {
  chevronRight: <path d="M6 3.5 10.5 8 6 12.5" />,
  chevronDown: <path d="M3.5 6 8 10.5 12.5 6" />,
  grip: (
    <>
      <path d="M6 4h.01M6 8h.01M6 12h.01M10 4h.01M10 8h.01M10 12h.01" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  close: <path d="m4.5 4.5 7 7m0-7-7 7" />,
  sun: (
    <>
      <circle cx="8" cy="8" r="2.75" />
      <path d="M8 1.5v1.2M8 13.3v1.2M1.5 8h1.2M13.3 8h1.2M3.4 3.4l.85.85M11.75 11.75l.85.85M12.6 3.4l-.85.85M4.25 11.75l-.85.85" />
    </>
  ),
  moon: <path d="M13.2 9.7A5.4 5.4 0 0 1 6.3 2.8a5.5 5.5 0 1 0 6.9 6.9Z" />,
  help: (
    <>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M6.3 6.3a1.8 1.8 0 1 1 2.8 1.5c-.7.5-1.1.9-1.1 1.8M8 11.2h.01" strokeLinecap="round" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4" />
      <path d="m10 10 3.2 3.2" strokeLinecap="round" />
    </>
  ),
  history: (
    <>
      <path d="M3 4.5V7h2.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.6 6.9A5 5 0 1 1 5 11.4" strokeLinecap="round" />
      <path d="M8 5.2V8l2 1.2" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  settings: (
    <>
      <path d="M2.5 5h11M2.5 11h11" strokeLinecap="round" />
      <circle cx="5.5" cy="5" r="1.4" fill="var(--surface)" />
      <circle cx="10.5" cy="11" r="1.4" fill="var(--surface)" />
    </>
  ),
  menu: (
    <>
      <path d="M2.5 4h11M2.5 8h11M2.5 12h11" strokeLinecap="round" />
    </>
  ),
  more: (
    <>
      <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2.5" strokeLinecap="round" />
    </>
  ),
  arrowLeft: <path d="M9.5 3.5 5 8l4.5 4.5M5 8h8" />,
  arrowRight: <path d="m6.5 3.5 4.5 4.5-4.5 4.5M11 8H3" />,
  arrowUp: <path d="M3.5 9.5 8 5l4.5 4.5M8 5v8" />,
  arrowDown: <path d="M3.5 6.5 8 11l4.5-4.5M8 11V3" />,
  trash: (
    <>
      <path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8h5.8l.6-8M6.8 7v3M9.2 7v3" />
    </>
  ),
  users: (
    <>
      <circle cx="5.5" cy="5.5" r="2" />
      <path d="M2 13c0-1.8 1.5-3 3.5-3s3.5 1.2 3.5 3" />
      <circle cx="11.5" cy="6.5" r="1.5" />
      <path d="M10 10.4c1.9-.4 4 .6 4 2.6" />
    </>
  ),
  cloudCheck: (
    <>
      <path d="M4.5 12.5h7a2.5 2.5 0 0 0 .4-5 3.8 3.8 0 0 0-7.2-1A2.8 2.8 0 0 0 4.5 12.5Z" />
      <path d="m6.5 9.8 1.2 1.2 2.4-2.5" />
    </>
  ),
  sync: (
    <>
      <path d="M12.5 6.2A4.7 4.7 0 0 0 4 5.3M3.5 9.8a4.7 4.7 0 0 0 8.5.9" strokeLinecap="round" />
      <path d="M12.5 3.7v2.5h-2.5M3.5 12.3V9.8h2.5" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
};

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {CONTENT[name]}
    </svg>
  );
}
