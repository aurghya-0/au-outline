import path from "node:path";
import { generateClientConfig as generatePureClientConfig } from "./clientConfig";
import type { ClientConfig, LaunchCommand, McpClient } from "./clientConfig";

export {
  MCP_CLIENTS,
  clientNote,
  formatClientConfig,
  formatCommand,
  generateClientConfig as generatePlainClientConfig,
  parseClient,
} from "./clientConfig";
export type { ClientConfig, LaunchCommand, McpClient } from "./clientConfig";

/** Decide how agent configs should launch this sidecar. */
export function detectLaunchCommand(
  argv1?: string | null,
  execPath: string = process.execPath,
  env: NodeJS.ProcessEnv = process.env,
): LaunchCommand {
  if (env.AU_OUTLINE_MCP_BIN) return { command: env.AU_OUTLINE_MCP_BIN, args: [] };
  const scriptArg = argv1 === undefined ? process.argv[1] : argv1;
  if (scriptArg) {
    const script = path.resolve(scriptArg);
    if (script.endsWith(".ts")) {
      let loader = "tsx";
      try {
        // Node --import accepts a file URL; a Windows drive path is misparsed as a package.
        loader = import.meta.resolve("tsx");
      } catch {
        // Fall back to package-name resolution from the agent's working directory.
      }
      return { command: execPath, args: ["--import", loader, script] };
    }
    if (script.endsWith(".js") || script.endsWith(".mjs")) {
      return { command: execPath, args: [script] };
    }
  }
  return { command: execPath, args: [] };
}

export function withDataDir(launch: LaunchCommand, dataDir?: string): LaunchCommand {
  if (!dataDir) return launch;
  return { ...launch, args: [...launch.args, "--data-dir", path.resolve(dataDir)] };
}

export function generateClientConfig(
  client: McpClient,
  launch: LaunchCommand,
  options: { dataDir?: string } = {},
): ClientConfig {
  return generatePureClientConfig(client, withDataDir(launch, options.dataDir));
}
