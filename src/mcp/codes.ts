export type ToolErrorCode =
  | "outline_not_found"
  | "node_not_found"
  | "invalid_outline_id"
  | "invalid_cursor"
  | "outline_too_large"
  | "unsupported_format"
  | "invalid_argument"
  | "cancelled"
  | "read_only"
  | "storage_error"
  | "writes_disabled"
  | "version_conflict"
  | "outline_in_use"
  | "outline_not_open"
  | "invalid_move"
  | "checkpoint_not_found"
  | "idempotency_conflict"
  | "bridge_unavailable"
  | "version_mismatch";

export interface ErrorDetails {
  [key: string]: unknown;
}

export type Frontier = Record<string, number>;

/** Browser-safe structured error shared by sidecar writes and the live app bridge. */
export class WriteError extends Error {
  readonly code: ToolErrorCode;
  readonly details: ErrorDetails | undefined;

  constructor(code: ToolErrorCode, message: string, details?: ErrorDetails) {
    super(message);
    this.name = "WriteError";
    this.code = code;
    this.details = details;
  }
}
