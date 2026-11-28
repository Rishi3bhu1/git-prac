/**
 * A generic MCP client. Look at the imports: it does NOT import the server's code, the connectors
 * or any contract. It knows nothing about Gmail, YouTube or GitHub at compile time.
 *
 * It connects, asks "what can you do?" (tools/list), and gets names, descriptions and JSON Schemas
 * back at runtime. That is exactly what Claude Desktop / Claude Code do — the only difference is
 * that there an LLM reads the list and picks the tool + arguments, while here YOU pick on the CLI.
 *
 *   pnpm demo:mcp                                            # list everything, call github_repo
 *   pnpm demo:mcp github_search_repos '{"query":"mcp"}'      # call any tool by name
 *   MCP_URL=http://127.0.0.1:3002/mcp pnpm demo:mcp          # same, over HTTP (run `pnpm dev:mcp-http` first)
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const [toolName = "github_repo", argsJson = '{"owner":"modelcontextprotocol","repo":"typescript-sdk"}'] =
  process.argv.slice(2);

const transport = process.env.MCP_URL
  ? new StreamableHTTPClientTransport(new URL(process.env.MCP_URL))
  : // stdio: the CLIENT spawns the server as a child process and talks over its stdin/stdout.
    new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", resolve(repoRoot, "apps/mcp-server/src/stdio.ts")],
      cwd: repoRoot,
      stderr: "inherit",
    });

const client = new Client({ name: "playground-cli", version: "0.1.0" });
await client.connect(transport); // => "initialize" handshake: versions + capabilities exchanged

const info = client.getServerVersion();
console.log(`Connected to ${info?.name} v${info?.version}`);

console.log("\n=== tools/list (discovered at runtime) ===");
const { tools } = await client.listTools();
for (const tool of tools) {
  console.log(`\n- ${tool.name}: ${tool.description}`);
  console.log(`  inputSchema: ${JSON.stringify(tool.inputSchema)}`);
}

console.log("\n=== resources/list ===");
const { resources } = await client.listResources();
for (const r of resources) console.log(`- ${r.uri}  (${r.name})`);

console.log("\n=== prompts/list ===");
const { prompts } = await client.listPrompts();
for (const p of prompts) console.log(`- ${p.name}: ${p.description}`);

console.log(`\n=== tools/call ${toolName} ${argsJson} ===`);
const result = await client.callTool({ name: toolName, arguments: JSON.parse(argsJson) as Record<string, unknown> });
for (const block of result.content as { type: string; text?: string }[]) {
  console.log(block.type === "text" ? block.text : block);
}
if (result.isError) process.exitCode = 1;

await client.close();
