import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CLI_HELP, parseCliArgs, runConfigCommand } from "./cli";
import { FsOutlineStorage } from "./fsStorage";
import { createOutlineMcpServer, MCP_SERVER_VERSION } from "./server";
import { OutlineService } from "./service";
import { OutlineWriter } from "./writer";

async function serve(dataDir: string, readOnly: boolean): Promise<void> {
  const storage = new FsOutlineStorage(dataDir, { writable: true });
  const service = new OutlineService(storage);
  const writer = new OutlineWriter({
    storage,
    dataDir,
    forceReadOnly: readOnly,
    onChanged: (outlineId) => service.invalidate(outlineId),
  });
  const server = createOutlineMcpServer(service, { writer });
  const transport = new StdioServerTransport();
  const shutdown = (): void => {
    service.close();
    void server.close().catch(() => {});
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  await server.connect(transport);
}

async function main(): Promise<void> {
  let cli;
  try {
    cli = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${CLI_HELP}`);
    process.exitCode = 2;
    return;
  }
  if (cli.command === "help") {
    process.stdout.write(CLI_HELP);
    return;
  }
  if (cli.command === "version") {
    process.stdout.write(`${MCP_SERVER_VERSION}\n`);
    return;
  }
  if (cli.command === "config") {
    try {
      process.stdout.write(`${runConfigCommand(cli)}\n`);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
    }
    return;
  }
  await serve(cli.dataDir, cli.readOnly);
}

main().catch((error) => {
  process.stderr.write(`au-outline-mcp failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
