export const MCP_CLIENTS = ["codex", "claude", "gemini", "antigravity", "pi", "omp"] as const;
export type McpClient = (typeof MCP_CLIENTS)[number];

export interface LaunchCommand {
  command: string;
  args: string[];
}

export interface ClientConfig {
  client: McpClient;
  label: string;
  configPath: string;
  configFormat: "toml" | "json";
  setupCommand: string;
  snippet: string;
  launch: LaunchCommand;
}

const CLIENT_INFO: Record<
  McpClient,
  { label: string; configPath: string; format: "toml" | "json"; setup: (cmd: string) => string; note: string }
> = {
  codex: {
    label: "OpenAI Codex",
    configPath: "~/.codex/config.toml",
    format: "toml",
    setup: (cmd) => `codex mcp add au-outline -- ${cmd}`,
    note: "Adds a [mcp_servers.au-outline] table. Restart Codex after editing the file by hand.",
  },
  claude: {
    label: "Claude Code",
    configPath: "~/.claude.json (user scope) or .mcp.json (project scope)",
    format: "json",
    setup: (cmd) => `claude mcp add --scope user au-outline -- ${cmd}`,
    note: "The JSON snippet is the mcpServers entry for .mcp.json or the user-scope section of ~/.claude.json.",
  },
  gemini: {
    label: "Gemini CLI",
    configPath: "~/.gemini/settings.json (user) or .gemini/settings.json (project)",
    format: "json",
    setup: (cmd) => `gemini mcp add au-outline ${cmd}`,
    note: "Adds an mcpServers entry to settings.json; run `gemini mcp list` to verify.",
  },
  antigravity: {
    label: "Google Antigravity",
    configPath: "~/.gemini/config/mcp_config.json (global) or .agents/mcp_config.json (workspace)",
    format: "json",
    setup: (cmd) => `agy mcp add au-outline -- ${cmd}`,
    note: "Antigravity App/IDE/CLI share mcp_config.json; use MCP Servers -> View raw config to edit it directly.",
  },
  pi: {
    label: "Pi",
    configPath: "~/.pi/agent/mcp.json (user) or .pi/mcp.json (project)",
    format: "json",
    setup: (cmd) => `pi mcp add au-outline -- ${cmd}`,
    note: "Pi validates the file against https://pi.dev/schemas/mcp.schema.json; run `pi mcp list` to verify.",
  },
  omp: {
    label: "Oh My Pi (omp)",
    configPath: "~/.omp/agent/mcp.json (user) or .omp/mcp.json (project)",
    format: "json",
    setup: (cmd) => `/mcp add au-outline -- ${cmd}`,
    note: "Run the /mcp add command inside an omp session, or edit the JSON file and run /mcp reload.",
  },
};

export function parseClient(value: string): McpClient {
  const normalized = value.trim().toLowerCase();
  if ((MCP_CLIENTS as readonly string[]).includes(normalized)) return normalized as McpClient;
  if (normalized === "openai-codex" || normalized === "openai_codex") return "codex";
  if (normalized === "claude-code" || normalized === "claude_code") return "claude";
  if (normalized === "oh-my-pi" || normalized === "ohmy pi" || normalized === "ohmy") return "omp";
  throw new Error(`Unknown MCP client "${value}". Expected one of: ${MCP_CLIENTS.join(", ")}`);
}

function quoteArg(arg: string): string {
  if (/^[A-Za-z0-9_./:\\-]+$/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

export function formatCommand(launch: LaunchCommand): string {
  return [launch.command, ...launch.args].map(quoteArg).join(" ");
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function jsonSnippet(client: McpClient, launch: LaunchCommand): string {
  const entry: Record<string, unknown> = {};
  if (client === "omp") entry.type = "stdio";
  entry.command = launch.command;
  entry.args = launch.args;
  const payload: Record<string, unknown> = { mcpServers: { "au-outline": entry } };
  if (client === "pi") payload.$schema = "https://pi.dev/schemas/mcp.schema.json";
  return JSON.stringify(payload, null, 2);
}

export function generateClientConfig(client: McpClient, launch: LaunchCommand): ClientConfig {
  const info = CLIENT_INFO[client];
  const cmd = formatCommand(launch);
  return {
    client,
    label: info.label,
    configPath: info.configPath,
    configFormat: info.format,
    setupCommand: info.setup(cmd),
    snippet:
      info.format === "toml"
        ? [
            "[mcp_servers.au-outline]",
            `command = ${tomlString(launch.command)}`,
            `args = [${launch.args.map(tomlString).join(", ")}]`,
          ].join("\n")
        : jsonSnippet(client, launch),
    launch,
  };
}

export function clientNote(client: McpClient): string {
  return CLIENT_INFO[client].note;
}

export function formatClientConfig(config: ClientConfig): string {
  return [
    `Client: ${config.label}`,
    `Config: ${config.configPath}`,
    `Launch: ${formatCommand(config.launch)}`,
    "",
    "Setup command:",
    config.setupCommand,
    "",
    "Config snippet:",
    config.snippet,
    "",
    `Note: ${clientNote(config.client)}`,
  ].join("\n");
}

export interface OnlineMcpEndpoint {
  url: string;
  token: string;
  oauthClientId?: string;
  oauthClientSecret?: string;
}

export interface OnlineClientConfig {
  client: McpClient;
  label: string;
  configPath: string;
  configFormat: "toml" | "json";
  setupCommand: string;
  snippet: string;
  url: string;
}

export function generateOnlineClientConfig(
  client: McpClient,
  endpoint: OnlineMcpEndpoint,
): OnlineClientConfig {
  const info = CLIENT_INFO[client];
  const token = endpoint.token || "<YOUR_MCP_TOKEN>";
  const auth = `Bearer ${token}`;
  const jsonPayload: Record<string, unknown> =
    client === "gemini"
      ? {
          mcpServers: {
            "au-outline": {
              httpUrl: endpoint.url,
              oauth: {
                enabled: true,
                clientId: endpoint.oauthClientId || "<OAUTH_CLIENT_ID>",
                clientSecret: endpoint.oauthClientSecret || "<OAUTH_CLIENT_SECRET>",
                scopes: ["mcp"],
              },
            },
          },
        }
      : {
          mcpServers: {
            "au-outline": {
              type: "http",
              url: endpoint.url,
              headers: { Authorization: auth },
            },
          },
        };
  if (client === "pi") jsonPayload.$schema = "https://pi.dev/schemas/mcp.schema.json";
  let setupCommand: string;
  switch (client) {
    case "codex":
      setupCommand = `codex mcp add au-outline --url ${quoteArg(endpoint.url)} --header ${quoteArg(`Authorization: ${auth}`)}`;
      break;
    case "claude":
      setupCommand = `claude mcp add --transport http --scope user au-outline ${quoteArg(endpoint.url)} --header ${quoteArg(`Authorization: ${auth}`)}`;
      break;
    case "gemini":
      setupCommand = `gemini mcp add --transport http au-outline ${quoteArg(endpoint.url)}`;
      break;
    case "antigravity":
      setupCommand = `agy mcp add --transport http au-outline ${quoteArg(endpoint.url)}`;
      break;
    case "pi":
      setupCommand = `pi mcp add --transport http au-outline ${quoteArg(endpoint.url)}`;
      break;
    case "omp":
      setupCommand = `/mcp add --transport http au-outline ${quoteArg(endpoint.url)} --header ${quoteArg(`Authorization: ${auth}`)}`;
      break;
  }
  const snippet =
    info.format === "toml"
      ? [
          "[mcp_servers.au-outline]",
          `url = ${tomlString(endpoint.url)}`,
          `http_headers = { Authorization = ${tomlString(auth)} }`,
        ].join("\n")
      : JSON.stringify(jsonPayload, null, 2);
  return {
    client,
    label: info.label,
    configPath: info.configPath,
    configFormat: info.format,
    setupCommand,
    snippet,
    url: endpoint.url,
  };
}

export function onlineClientNote(client: McpClient): string {
  switch (client) {
    case "codex":
      return "Adds an HTTP [mcp_servers.au-outline] table with the Authorization header. Restart Codex after editing by hand.";
    case "claude":
      return "Uses the Streamable HTTP transport with an Authorization header; the JSON snippet works for .mcp.json or user scope.";
    case "gemini":
      return "Uses OAuth: create an OAuth client under Settings → MCP server, put its id/secret in settings.json, then run /mcp auth au-outline in Gemini CLI (or run `gemini mcp add` and let it discover OAuth via dynamic registration).";
    case "antigravity":
      return "Antigravity shares mcp_config.json across App/IDE/CLI; add the Authorization header in the raw config if the CLI does not accept it.";
    case "pi":
      return "Pi validates the file against https://pi.dev/schemas/mcp.schema.json; run `pi mcp list` to verify.";
    case "omp":
      return "Run the /mcp add command inside an omp session, or edit the JSON file and run /mcp reload.";
  }
}
