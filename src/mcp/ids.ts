import { ToolError } from "./errors";

const OUTLINE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidOutlineId(id: string): boolean {
  return OUTLINE_ID_RE.test(id);
}

export function requireOutlineId(id: string): void {
  if (!isValidOutlineId(id)) {
    throw new ToolError("invalid_outline_id", "Outline id must be 1-64 ASCII letters, digits, '-' or '_'");
  }
}
