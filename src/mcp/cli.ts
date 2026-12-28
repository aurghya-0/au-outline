import {
  MCP_CLIENTS,
  clientNote,
  detectLaunchCommand,
  formatClientConfig,
  generateClientConfig,
  parseClient,
} from "./config";
import { defaultDataDir } from "./fsStorage";
import { MCP_SERVER_NAME, MCP_SERVER_VERSION } from "./server";

export interface ParsedCli {
  command: "serve" | "config" | "help" | "version";
  dataDir: string;
  client?: string;
  json: boolean;
  readOnly: boolean;
}

export const CLI_HELP = `Usage: ${MCP_SERVER_NAME} [serve] [--data-dir <path>] [--read-only]
       ${MCP_SERVER_NAME} config <client> [--data-dir <path>] [--json]
       ${MCP_SERVER_NAME} --version | --help

Commands:
  serve                  Run the MCP stdio server (default; reads always work, writes require Settings opt-in).
  config <client>        Print the config/CLI invocation for an agent.
                         Clients: ${MCP_CLIENTS.join(", ")}
Options:
  --data-dir <path>      au-outline app data directory (default: platform app-data dir or AU_OUTLINE_DATA_DIR)
  --read-only            Force all write tools off for this process.
  --json                 With config, print machine-readable JSON.
`;

export function parseCliArgs(argv: string[]): ParsedCli {
  let dataDir = process.env.AU_OUTLINE_DATA_DIR ?? "";
  let json = false;
  let readOnly = false;
  let command: ParsedCli["command"] = "serve";
  let commandSeen = false;
  let client: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") return { command: "help", dataDir, json, readOnly };
    if (arg === "--version" || arg === "-V") return { command: "version", dataDir, json, readOnly };
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--read-only") {
      readOnly = true;
      continue;
    }
    if (arg === "--data-dir") {
      const value = argv[++i];
      if (!value) throw new Error("--data-dir requires a path");
      dataDir = value;
      continue;
    }
    if (arg.startsWith("--data-dir=")) {
      dataDir = arg.slice("--data-dir=".length);
      if (!dataDir) throw new Error("--data-dir requires a path");
      continue;
    }
    if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
    if (!commandSeen) {
      if (arg === "serve" || arg === "config") {
        command = arg;
        commandSeen = true;
        continue;
      }
      throw new Error(`Unknown command: ${arg}`);
    }
    if (command === "config" && client === undefined) {
      client = arg;
      continue;
    }
    throw new Error(`Unexpected argument: ${arg}`);
  }
  if (command === "config" && !client) throw new Error("config requires a client name");
  return { command, dataDir: dataDir || defaultDataDir(), client, json, readOnly };
}

export function runConfigCommand(cli: ParsedCli): string {
  if (!cli.client) throw new Error("config requires a client name");
  const client = parseClient(cli.client);
  const launch = detectLaunchCommand();
  const config = generateClientConfig(client, launch, { dataDir: cli.dataDir });
  if (cli.json) {
    return JSON.stringify({ ...config, note: clientNote(client) }, null, 2);
  }
  return formatClientConfig(config);
}

export { MCP_SERVER_VERSION };
