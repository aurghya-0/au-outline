import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { errorResult, okResult, resourceError, toToolResult, ToolError } from "./errors";
import { isValidOutlineId } from "./fsStorage";
import type { OutlineService } from "./service";

export const MCP_SERVER_NAME = "au-outline-mcp";
export const MCP_SERVER_VERSION = "0.1.0";

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;

async function runTool<T extends Record<string, unknown>>(
  extra: Extra,
  fn: () => Promise<T>,
): Promise<CallToolResult> {
  if (extra.signal.aborted) return errorResult("cancelled", "Request was cancelled");
  try {
    const result = await fn();
    if (extra.signal.aborted) return errorResult("cancelled", "Request was cancelled");
    return okResult(result);
  } catch (error) {
    return toToolResult(error);
  }
}

function variablesString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

export function createOutlineMcpServer(service: OutlineService): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    {
      instructions:
        "Read-only access to local au-outline notes. Use list_outlines, get_outline (paginated), get_node, search_outlines and export_outline. Resources outline://{outlineId} and outline://{outlineId}/node/{nodeId} return Markdown snapshots. This server never writes outlines, runs a network listener, or reads settings/tokens.",
    },
  );

  server.registerTool(
    "list_outlines",
    {
      title: "List outlines",
      description: "List local outlines with id, title, updated time, node count and whether the outline is local-only. Read-only.",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (_args, extra) => runTool(extra, () => service.listOutlines()),
  );

  server.registerTool(
    "get_outline",
    {
      title: "Get outline",
      description:
        "Read outline rows in document order (expanded, no UI collapse/zoom) with node id, parent, depth, rank, text and todo status. Paginated with an opaque cursor; default limit 200, max 1000, response byte cap 256 KiB by default. Optional rootId returns one subtree; maxDepth limits relative depth.",
      inputSchema: {
        outlineId: z.string().describe("Outline id from list_outlines"),
        rootId: z.string().optional().describe("Optional subtree root node id"),
        cursor: z.string().optional().describe("Opaque cursor from a previous get_outline response"),
        limit: z.number().int().min(1).max(1000).optional().describe("Rows per page (default 200, max 1000)"),
        maxDepth: z.number().int().min(0).max(200).optional().describe("Maximum depth relative to root/top level"),
        maxBytes: z.number().int().min(16384).max(1048576).optional().describe("Response byte cap (16 KiB-1 MiB)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, extra) => runTool(extra, () => service.getOutline(args)),
  );

  server.registerTool(
    "get_node",
    {
      title: "Get node",
      description:
        "Read one node's text, status, tags, ancestors, direct children and same-outline backlinks. Returns structured node_not_found when the id is missing in the outlined state.",
      inputSchema: {
        outlineId: z.string().describe("Outline id"),
        nodeId: z.string().describe("Node id"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, extra) => runTool(extra, () => service.getNode(args)),
  );

  server.registerTool(
    "search_outlines",
    {
      title: "Search outlines",
      description:
        "Search all local outlines using the desktop syntax: plain text plus tag:, status:todo|doing|done|none, has:reminder, due:today|tomorrow|week|overdue. Returns outline title, breadcrumb, match offset/length and a cursor. Cached per process; stats are refreshed when outline files change.",
      inputSchema: {
        query: z.string().describe("Search query, e.g. 'launch status:todo tag:work'"),
        limit: z.number().int().min(1).max(200).optional().describe("Hits per page (default 50, max 200)"),
        cursor: z.string().optional().describe("Opaque cursor from a previous search_outlines response"),
        maxBytes: z.number().int().min(16384).max(1048576).optional().describe("Response byte cap (16 KiB-1 MiB)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, extra) => runTool(extra, () => service.searchOutlines(args)),
  );

  server.registerTool(
    "export_outline",
    {
      title: "Export outline",
      description: "Export one outline as Markdown, OPML 2.0 or JSON (same formats and 5 MB cap as the desktop app).",
      inputSchema: {
        outlineId: z.string().describe("Outline id"),
        format: z.string().describe("markdown, opml or json"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, extra) => runTool(extra, () => service.exportOutline(args)),
  );

  const outlineTemplate = new ResourceTemplate("outline://{outlineId}", {
    list: async () => ({ resources: await service.listResourceMetadata() }),
    complete: {
      outlineId: async (value) => {
        const { outlines } = await service.listOutlines();
        return outlines.map((o) => o.id).filter((id) => id.includes(value)).slice(0, 50);
      },
    },
  });

  server.registerResource(
    "outline",
    outlineTemplate,
    {
      title: "Outline (Markdown)",
      description: "Markdown snapshot of one local outline, starting with a title heading.",
      mimeType: "text/markdown",
    },
    async (uri, variables): Promise<ReadResourceResult> => {
      try {
        const outlineId = variablesString(variables.outlineId);
        if (!isValidOutlineId(outlineId)) {
          throw new ToolError("invalid_outline_id", "Invalid outline id in resource URI");
        }
        const text = await service.readOutlineResource(outlineId);
        return { contents: [{ uri: uri.href, mimeType: "text/markdown", text }] };
      } catch (error) {
        if (error instanceof ToolError) throw resourceError(error.code, error.message);
        throw resourceError("storage_error", "Unable to read outline resource");
      }
    },
  );

  const nodeTemplate = new ResourceTemplate("outline://{outlineId}/node/{nodeId}", { list: undefined });
  server.registerResource(
    "outline-node",
    nodeTemplate,
    {
      title: "Outline subtree (Markdown)",
      description: "Markdown snapshot of one node and its descendants.",
      mimeType: "text/markdown",
    },
    async (uri, variables): Promise<ReadResourceResult> => {
      try {
        const outlineId = variablesString(variables.outlineId);
        const nodeId = variablesString(variables.nodeId);
        if (!isValidOutlineId(outlineId)) {
          throw new ToolError("invalid_outline_id", "Invalid outline id in resource URI");
        }
        if (nodeId.length === 0 || nodeId.length > 128) {
          throw new ToolError("node_not_found", "Invalid node id in resource URI");
        }
        const text = await service.readNodeResource(outlineId, nodeId);
        return { contents: [{ uri: uri.href, mimeType: "text/markdown", text }] };
      } catch (error) {
        if (error instanceof ToolError) throw resourceError(error.code, error.message);
        throw resourceError("storage_error", "Unable to read node resource");
      }
    },
  );

  return server;
}
