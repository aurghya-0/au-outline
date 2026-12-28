export const MCP_CLIENTS = ["codex", "claude", "antigravity", "pi", "omp"] as const;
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
