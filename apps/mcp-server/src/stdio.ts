/**
 * Transport #1: stdio.
 * The client (Claude Desktop / Claude Code / apps/mcp-client) STARTS this process and talks
 * JSON-RPC over its stdin/stdout. That is why nothing here may write to stdout except the
 * protocol itself — logs go to stderr.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

const server = createServer();
await server.connect(new StdioServerTransport());
console.error("[mcp-server] running on stdio");
