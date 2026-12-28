import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import { SubscribeRequestSchema, UnsubscribeRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { errorResult, okResult, resourceError, toToolResult, ToolError } from "./errors";
import { isValidOutlineId } from "./fsStorage";
import type { OutlineService } from "./service";
import type { OutlineWriter } from "./writer";
import { MCP_SERVER_NAME, MCP_SERVER_VERSION } from "./version";

export { MCP_SERVER_NAME, MCP_SERVER_VERSION };

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const DESTRUCTIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

const expectedVersion = z.record(z.string(), z.number().int().min(0)).optional();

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

export interface McpServerOptions {
  /** When present, opt-in write tools are registered and route through the lock/bridge controller. */
  writer?: OutlineWriter;
}

export function createOutlineMcpServer(service: OutlineService, options: McpServerOptions = {}): McpServer {
  const writer = options.writer;
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    {
      capabilities: { resources: { subscribe: true, listChanged: true } },
      instructions: writer
        ? "Local au-outline notes over stdio. Read tools: list_outlines, get_outline, get_node, search_outlines, export_outline. Opt-in write tools are disabled unless 'Allow MCP writes' is enabled in au-outline Settings and are rejected with --read-only. Resources outline://{outlineId} and outline://{outlineId}/node/{nodeId} return Markdown snapshots; live bridge writes emit resource updated notifications. No network listener; never reads sync tokens/keychain."
        : "Read-only access to local au-outline notes. Use list_outlines, get_outline (paginated), get_node, search_outlines and export_outline. Resources outline://{outlineId} and outline://{outlineId}/node/{nodeId} return Markdown snapshots. This server never writes outlines, runs a network listener, or reads settings/tokens.",
    },
  );
  const subscriptions = new Set<string>();
  const notifyOutline = async (outlineId: string): Promise<void> => {
    for (const uri of [...subscriptions]) {
      if (uri === `outline://${outlineId}` || uri.startsWith(`outline://${outlineId}/`)) {
        await server.server.sendResourceUpdated({ uri }).catch(() => {});
      }
    }
  };
  if (writer) {
    server.server.setRequestHandler(SubscribeRequestSchema, async (request) => {
      subscriptions.add(request.params.uri);
      return {};
    });
    server.server.setRequestHandler(UnsubscribeRequestSchema, async (request) => {
      subscriptions.delete(request.params.uri);
      return {};
    });
  }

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

  if (writer) {
    const runWrite = async (tool: string, args: Record<string, unknown>, extra: Extra): Promise<CallToolResult> => {
      if (extra.signal.aborted) return errorResult("cancelled", "Request was cancelled");
      try {
        const clientInfo = server.server.getClientVersion();
        const client = clientInfo ? { name: clientInfo.name, version: clientInfo.version } : null;
        const result = await writer.execute(tool, args, client);
        if (extra.signal.aborted) return errorResult("cancelled", "Request was cancelled");
        const isDryRun = tool === "apply_edits" && args.dryRun === true;
        if (tool !== "list_history" && !isDryRun && typeof result.outlineId === "string") {
          await notifyOutline(result.outlineId);
        }
        return okResult(result);
      } catch (error) {
        return toToolResult(error);
      }
    };
    const writeDefs: Array<{
      name: string;
      title: string;
      description: string;
      inputSchema: Record<string, z.ZodType>;
      annotations: typeof WRITE_ANNOTATIONS | typeof DESTRUCTIVE_ANNOTATIONS;
    }> = [
      {
        name: "create_outline",
        title: "Create outline",
        description: "Create a new outline with a title and optional Markdown tree. Returns the new outline id and frontier. Optimistic: does not switch the app's open outline.",
        inputSchema: { title: z.string().max(1000), markdown: z.string().optional() },
        annotations: WRITE_ANNOTATIONS,
      },
      {
        name: "rename_outline",
        title: "Rename outline",
        description: "Rename an outline (alias: set_outline_title). Supports expectedVersion.",
        inputSchema: { outlineId: z.string(), title: z.string().max(1000), expectedVersion },
        annotations: WRITE_ANNOTATIONS,
      },
      {
        name: "set_outline_title",
        title: "Set outline title",
        description: "Rename an outline (alias of rename_outline). Supports expectedVersion.",
        inputSchema: { outlineId: z.string(), title: z.string().max(1000), expectedVersion },
        annotations: WRITE_ANNOTATIONS,
      },
      {
        name: "delete_outline",
        title: "Delete outline (trash)",
        description: "Move a local outline to the recoverable local trash directory and remove it from the index. R2 remote objects are never deleted. Supports expectedVersion.",
        inputSchema: { outlineId: z.string(), expectedVersion },
        annotations: DESTRUCTIVE_ANNOTATIONS,
      },
      {
        name: "append_markdown",
        title: "Append Markdown",
        description: "Parse a Markdown heading/list tree and append nodes under the root or parentId, after optional afterId. Max 5000 nodes, 5 MB/1 MB text caps.",
        inputSchema: {
          outlineId: z.string(),
          markdown: z.string(),
          parentId: z.string().nullable().optional(),
          afterId: z.string().nullable().optional(),
          expectedVersion,
        },
        annotations: WRITE_ANNOTATIONS,
      },
      {
        name: "paste_outline",
        title: "Paste outline text",
        description: "Alias for append_markdown accepting text (Markdown/plain list). Appends under root or parentId/afterId.",
        inputSchema: {
          outlineId: z.string(),
          text: z.string(),
          parentId: z.string().nullable().optional(),
          afterId: z.string().nullable().optional(),
          expectedVersion,
        },
        annotations: WRITE_ANNOTATIONS,
      },
      {
        name: "add_node",
        title: "Add node",
        description: "Insert one node with text under parentId (null = root) after optional afterId.",
        inputSchema: {
          outlineId: z.string(),
          parentId: z.string().nullable().optional(),
          afterId: z.string().nullable().optional(),
          text: z.string(),
          expectedVersion,
        },
        annotations: WRITE_ANNOTATIONS,
      },
      {
        name: "set_node_text",
        title: "Set node text",
        description: "Replace a node's text as a minimal Loro splice.",
        inputSchema: { outlineId: z.string(), nodeId: z.string(), text: z.string(), expectedVersion },
        annotations: WRITE_ANNOTATIONS,
      },
      {
        name: "set_node_status",
        title: "Set node status",
        description: "Set structured todo status to todo, doing, done or null.",
        inputSchema: {
          outlineId: z.string(),
          nodeId: z.string(),
          status: z.enum(["todo", "doing", "done"]).nullable(),
          expectedVersion,
        },
        annotations: WRITE_ANNOTATIONS,
      },
      {
        name: "move_node",
        title: "Move node",
        description: "Move one node before/after/inside targetId; rejects cycles and invalid moves without writing.",
        inputSchema: {
          outlineId: z.string(),
          nodeId: z.string(),
          targetId: z.string(),
          position: z.enum(["before", "after", "inside"]),
          expectedVersion,
        },
        annotations: WRITE_ANNOTATIONS,
      },
      {
        name: "indent_node",
        title: "Indent node",
        description: "Indent a node under its previous sibling.",
        inputSchema: { outlineId: z.string(), nodeId: z.string(), expectedVersion },
        annotations: WRITE_ANNOTATIONS,
      },
      {
        name: "outdent_node",
        title: "Outdent node",
        description: "Outdent a node to after its parent.",
        inputSchema: { outlineId: z.string(), nodeId: z.string(), expectedVersion },
        annotations: WRITE_ANNOTATIONS,
      },
      {
        name: "delete_node",
        title: "Delete node",
        description: "Tombstone a node and its descendants in one undoable transaction (recoverable via history/checkpoint).",
        inputSchema: { outlineId: z.string(), nodeId: z.string(), expectedVersion },
        annotations: DESTRUCTIVE_ANNOTATIONS,
      },
      {
        name: "apply_edits",
        title: "Apply edit batch",
        description:
          "Apply an ordered batch of edits in one undo step. Edit ops: add_node{parentId?,afterId?,text}, set_node_text{nodeId,text}, set_node_status{nodeId,status}, move_node{nodeId,targetId,position}, indent_node/outdent_node/delete_node{nodeId}, append_markdown{markdown,parentId?,afterId?}, rename_outline{title}. Max 200 edits / 1 MB text. dryRun predicts changed ids without writing. idempotencyKey makes retries safe.",
        inputSchema: {
          outlineId: z.string(),
          edits: z.array(z.record(z.string(), z.unknown())),
          dryRun: z.boolean().optional(),
          idempotencyKey: z.string().optional(),
          expectedVersion,
        },
        annotations: DESTRUCTIVE_ANNOTATIONS,
      },
      {
        name: "list_history",
        title: "List history checkpoints",
        description: "List local history checkpoints for an outline (ids, timestamps, labels, frontiers).",
        inputSchema: { outlineId: z.string() },
        annotations: READ_ONLY_ANNOTATIONS,
      },
      {
        name: "restore_checkpoint",
        title: "Restore history checkpoint",
        description: "Restore an outline to a local history checkpoint as a new undoable version. Supports expectedVersion.",
        inputSchema: { outlineId: z.string(), checkpointId: z.string(), expectedVersion },
        annotations: DESTRUCTIVE_ANNOTATIONS,
      },
    ];
    for (const def of writeDefs) {
      server.registerTool(
        def.name,
        {
          title: def.title,
          description: def.description,
          inputSchema: def.inputSchema,
          annotations: def.annotations,
        },
        async (args, extra) => runWrite(def.name, args as Record<string, unknown>, extra),
      );
    }
  }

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
