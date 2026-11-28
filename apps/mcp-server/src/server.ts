/**
 * The MCP server. Notice what is NOT here compared to the REST API:
 *   - no URLs, no HTTP methods, no routes
 *   - no shared contract package that clients must import
 *
 * Each tool carries its own name + human description + input schema. When a client (Claude Desktop,
 * Claude Code, Cursor, apps/mcp-client ...) connects, it calls `tools/list` and receives all of that
 * as JSON. The LLM reads the descriptions and decides which tool to call and with what arguments.
 * Add a tool here, restart the server, and every client sees it — no client code changes.
 *
 * The three MCP primitives are all shown:
 *   tools     -> actions the model can call (registerTool)
 *   resources -> read-only data the client can load into context (registerResource)
 *   prompts   -> reusable prompt templates the user can pick (registerPrompt)
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { connectorStatus, github, gmail, youtube } from "@playground/connectors";

/** Runs a connector call and turns the outcome into an MCP tool result (errors become isError results). */
async function run(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    const data = await fn();
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  } catch (err) {
    return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
  }
}

const readOnly = { readOnlyHint: true, openWorldHint: true } as const;

export function createServer(): McpServer {
  const server = new McpServer({ name: "connectors-playground", version: "0.1.0" });

  // ---------------- Gmail ----------------
  server.registerTool(
    "gmail_search",
    {
      title: "Search Gmail",
      description:
        "Search the user's Gmail inbox. Supports Gmail search operators like `from:alice`, `is:unread`, " +
        "`newer_than:7d`, `subject:invoice`. Returns id, sender, subject, date and snippet for each email. " +
        "Use gmail_read with an id to get the full body.",
      inputSchema: {
        query: z.string().default("").describe("Gmail search query; empty returns the latest emails"),
        maxResults: z.number().int().min(1).max(25).default(10),
      },
      annotations: readOnly,
    },
    ({ query, maxResults }) => run(() => gmail.searchEmails({ query, maxResults })),
  );

  server.registerTool(
    "gmail_read",
    {
      title: "Read an email",
      description: "Read one Gmail message, including the plain-text body, by its id (from gmail_search).",
      inputSchema: { id: z.string().min(1).describe("Message id from gmail_search") },
      annotations: readOnly,
    },
    ({ id }) => run(() => gmail.getEmail({ id })),
  );

  server.registerTool(
    "gmail_create_draft",
    {
      title: "Create a Gmail draft",
      description:
        "Create a draft email in the user's Gmail. The draft is NOT sent; the user reviews and sends it from Gmail.",
      inputSchema: {
        to: z.email().describe("Recipient email address"),
        subject: z.string().max(300),
        body: z.string().max(50_000).describe("Plain-text body"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    (input) => run(() => gmail.createDraft(input)),
  );

  // ---------------- YouTube ----------------
  server.registerTool(
    "youtube_search",
    {
      title: "Search YouTube",
      description: "Search YouTube for videos. Returns video id, title, channel, publish date and URL.",
      inputSchema: {
        query: z.string().min(1),
        maxResults: z.number().int().min(1).max(25).default(5),
      },
      annotations: readOnly,
    },
    ({ query, maxResults }) => run(() => youtube.searchVideos({ query, maxResults })),
  );

  server.registerTool(
    "youtube_video_details",
    {
      title: "YouTube video details",
      description: "Get the full description, duration (ISO 8601) and view/like/comment counts of a YouTube video.",
      inputSchema: { videoId: z.string().min(1).describe("e.g. dQw4w9WgXcQ") },
      annotations: readOnly,
    },
    ({ videoId }) => run(() => youtube.getVideo({ videoId })),
  );

  // ---------------- GitHub ----------------
  server.registerTool(
    "github_repo",
    {
      title: "GitHub repository info",
      description: "Get stars, forks, open issue count, language and description of a public GitHub repository.",
      inputSchema: { owner: z.string().describe("e.g. vercel"), repo: z.string().describe("e.g. turborepo") },
      annotations: readOnly,
    },
    (input) => run(() => github.getRepo(input)),
  );

  server.registerTool(
    "github_issues",
    {
      title: "List GitHub issues",
      description: "List issues (not pull requests) of a GitHub repository.",
      inputSchema: {
        owner: z.string(),
        repo: z.string(),
        state: z.enum(["open", "closed", "all"]).default("open"),
        limit: z.number().int().min(1).max(50).default(10),
      },
      annotations: readOnly,
    },
    (input) => run(() => github.listIssues(input)),
  );

  server.registerTool(
    "github_releases",
    {
      title: "List GitHub releases",
      description:
        "List the latest published releases of a GitHub repository, newest first: tag, name, date, URL and " +
        "release notes (truncated to 2000 chars). Use it to answer 'what changed in the latest version?' " +
        "or 'when was X last released?'.",
      inputSchema: {
        owner: z.string(),
        repo: z.string(),
        limit: z.number().int().min(1).max(30).default(5),
        includePrereleases: z.boolean().default(true).describe("Set false to return only stable releases"),
      },
      annotations: readOnly,
    },
    (input) => run(() => github.listReleases(input)),
  );

  server.registerTool(
    "github_search_repos",
    {
      title: "Search GitHub repositories",
      description: "Search GitHub repositories. Supports qualifiers like `language:rust stars:>1000 topic:mcp`.",
      inputSchema: { query: z.string().min(1), limit: z.number().int().min(1).max(25).default(5) },
      annotations: readOnly,
    },
    (input) => run(() => github.searchRepos(input)),
  );

  // ---------------- Resource ----------------
  server.registerResource(
    "connector-status",
    "playground://connectors/status",
    {
      title: "Connector status",
      description: "Which connectors are configured on this server",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(connectorStatus(), null, 2) }],
    }),
  );

  // ---------------- Prompt ----------------
  server.registerPrompt(
    "inbox-digest",
    {
      title: "Inbox digest",
      description: "Summarise recent emails and suggest which need a reply",
      argsSchema: { days: z.string().optional().describe("How many days back (default 1)") },
    },
    ({ days }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `Use gmail_search with query "newer_than:${days ?? "1"}d" to fetch my recent emails. ` +
              "Group them by topic, give a one-line summary of each, and list the ones that need a reply from me.",
          },
        },
      ],
    }),
  );

  return server;
}
