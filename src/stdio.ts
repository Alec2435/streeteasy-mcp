import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildServer } from "./mcp";

/**
 * Local stdio entry point. Run this from a residential IP (e.g. your machine)
 * and register it with an MCP client like Claude Code:
 *
 *   claude mcp add streeteasy -- node /abs/path/to/dist/stdio.js
 *
 * The local process talks directly to StreetEasy from the user's residential
 * connection. There is intentionally no HTTP listener, OAuth flow, proxy
 * setting, or configurable upstream endpoint in this build.
 *
 * NOTE: never write to stdout here — stdout is the JSON-RPC channel. Use
 * stderr for diagnostics.
 */
async function main(): Promise<void> {
  const server = buildServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("streeteasy-mcp (local stdio) ready — direct\n");
}

main().catch((err) => {
  process.stderr.write(`streeteasy-mcp failed to start: ${String(err)}\n`);
  process.exit(1);
});
