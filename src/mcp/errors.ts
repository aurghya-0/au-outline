import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type McpToolErrorCode =
  | "outline_not_found"
  | "node_not_found"
  | "invalid_outline_id"
  | "invalid_cursor"
  | "outline_too_large"
  | "unsupported_format"
  | "invalid_argument"
  | "cancelled"
  | "read_only"
  | "storage_error";

export class ToolError extends Error {
  readonly code: McpToolErrorCode;

  constructor(code: McpToolErrorCode, message: string) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}

export function okResult(data: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

export function errorResult(code: McpToolErrorCode, message: string): CallToolResult {
  const data = { error: { code, message } };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

export function toToolResult(error: unknown): CallToolResult {
  if (error instanceof ToolError) return errorResult(error.code, error.message);
  return errorResult("storage_error", "Unable to read local outlines");
}

export function resourceError(code: McpToolErrorCode, message: string): McpError {
  return new McpError(ErrorCode.InvalidParams, `${code}: ${message}`);
}
