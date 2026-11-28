/**
 * Transport #2: Streamable HTTP (what "remote MCP servers" use).
 * Same server, same tools — only the pipe changes. Clients POST JSON-RPC messages to /mcp.
 * This one is stateless: each request gets a fresh server instance, which is the simplest model.
 *
 * Bound to 127.0.0.1 with no auth on purpose: it is a local learning server. A real remote MCP
 * server must sit behind OAuth (the MCP spec defines an OAuth 2.1 flow for this).
 */
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { env } from "@playground/connectors";
import { createServer } from "./server.js";

const PORT = Number(env("MCP_HTTP_PORT") ?? 3002);
const MAX_BODY = 1_000_000;

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error("Body too large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function jsonRpcError(code: number, message: string) {
  return JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null });
}

const httpServer = createHttpServer(async (req, res) => {
  const { pathname } = new URL(req.url ?? "/", "http://localhost");
  if (pathname !== "/mcp") {
    res.writeHead(404, { "content-type": "text/plain" }).end("MCP endpoint is POST /mcp");
    return;
  }
  if (req.method !== "POST") {
    res.writeHead(405, { allow: "POST", "content-type": "application/json" });
    res.end(jsonRpcError(-32000, "Method not allowed: this server is stateless, use POST."));
    return;
  }

  let body: unknown;
  try {
    body = await readJson(req);
  } catch {
    res.writeHead(400, { "content-type": "application/json" }).end(jsonRpcError(-32700, "Parse error"));
    return;
  }

  const server = createServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
    enableDnsRebindingProtection: true,
    allowedHosts: [`127.0.0.1:${PORT}`, `localhost:${PORT}`],
  });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (err) {
    console.error("[mcp-server] request failed", err);
    if (!res.headersSent) {
      res.writeHead(500, { "content-type": "application/json" }).end(jsonRpcError(-32603, "Internal error"));
    }
  }
});

httpServer.listen(PORT, "127.0.0.1", () => {
  console.error(`[mcp-server] Streamable HTTP on http://127.0.0.1:${PORT}/mcp`);
});
