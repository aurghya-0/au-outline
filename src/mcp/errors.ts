import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ErrorDetails, ToolErrorCode } from "./codes";
import { WriteError } from "./codes";

export type McpToolErrorCode = ToolErrorCode;

export class ToolError extends Error {
  readonly code: McpToolErrorCode;
  readonly details: ErrorDetails | undefined;

  constructor(code: McpToolErrorCode, message: string, details?: ErrorDetails) {
    super(message);
    this.name = "ToolError";
    this.code = code;
    this.details = details;
  }
}

export function okResult(data: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

export function errorResult(
  code: McpToolErrorCode,
  message: string,
  details?: ErrorDetails,
): CallToolResult {
  const data = { error: { code, message, ...(details ?? {}) } };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

export function toToolResult(error: unknown): CallToolResult {
  if (error instanceof ToolError) return errorResult(error.code, error.message, error.details);
  if (error instanceof WriteError) return errorResult(error.code, error.message, error.details);
  return errorResult("storage_error", "Unable to access local outlines");
}

export function resourceError(code: McpToolErrorCode, message: string): McpError {
  return new McpError(ErrorCode.InvalidParams, `${code}: ${message}`);
}
