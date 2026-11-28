/**
 * THE CONTRACT.
 *
 * In the REST world, server and client must agree *ahead of time* on:
 *   - which URLs exist and which HTTP method each uses
 *   - the shape of path params, query string and body
 *   - the shape of the response
 *
 * This file is that agreement. The server (apps/api-server) is forced by TypeScript to implement
 * every endpoint listed here, and the client (apps/api-client) imports it to get typed calls.
 * Change a field here and BOTH sides must be updated and redeployed together.
 *
 * In real companies this is usually an OpenAPI/Swagger file, a .proto file (gRPC) or a GraphQL schema.
 * Compare with apps/mcp-server, which has no shared file like this: clients ask the server
 * at runtime "what can you do?" (tools/list) instead.
 */
import { z } from "zod";

// ---------- Shared shapes ----------
export const EmailSummary = z.object({
  id: z.string(),
  threadId: z.string(),
  from: z.string(),
  subject: z.string(),
  date: z.string(),
  snippet: z.string(),
});
export const Email = EmailSummary.extend({ to: z.string(), body: z.string() });
export const Draft = z.object({ draftId: z.string(), messageId: z.string() });

export const VideoSummary = z.object({
  videoId: z.string(),
  title: z.string(),
  channelTitle: z.string(),
  publishedAt: z.string(),
  description: z.string(),
  url: z.string(),
});
export const VideoDetails = VideoSummary.extend({
  duration: z.string(),
  viewCount: z.number(),
  likeCount: z.number(),
  commentCount: z.number(),
});

export const RepoSummary = z.object({
  fullName: z.string(),
  description: z.string(),
  stars: z.number(),
  forks: z.number(),
  openIssues: z.number(),
  language: z.string(),
  defaultBranch: z.string(),
  url: z.string(),
  updatedAt: z.string(),
});
export const Issue = z.object({
  number: z.number(),
  title: z.string(),
  state: z.string(),
  author: z.string(),
  labels: z.array(z.string()),
  comments: z.number(),
  url: z.string(),
  createdAt: z.string(),
});

export const Release = z.object({
  tag: z.string(),
  name: z.string(),
  author: z.string(),
  prerelease: z.boolean(),
  publishedAt: z.string(),
  url: z.string(),
  notes: z.string(),
});

/** Query strings are text, so "false" must be parsed explicitly (z.coerce.boolean() would make it true). */
const QueryBool = (def: boolean) =>
  z
    .enum(["true", "false"])
    .default(def ? "true" : "false")
    .transform((v) => v === "true");

const Limit = (max: number, def: number) => z.coerce.number().int().min(1).max(max).default(def);
const OwnerRepo = z.object({
  owner: z.string().regex(/^[\w.-]+$/),
  repo: z.string().regex(/^[\w.-]+$/),
});

// ---------- Endpoints ----------
export interface Endpoint {
  method: "GET" | "POST";
  path: string;
  summary: string;
  params?: z.ZodObject;
  query?: z.ZodObject;
  body?: z.ZodObject;
  response: z.ZodType;
}

export const contract = {
  gmailSearch: {
    method: "GET",
    path: "/gmail/messages",
    summary: "Search the mailbox with Gmail search syntax",
    query: z.object({ q: z.string().default(""), max: Limit(25, 10) }),
    response: z.array(EmailSummary),
  },
  gmailGet: {
    method: "GET",
    path: "/gmail/messages/:id",
    summary: "Read one email including its body",
    params: z.object({ id: z.string().min(1) }),
    response: Email,
  },
  gmailCreateDraft: {
    method: "POST",
    path: "/gmail/drafts",
    summary: "Create a draft (not sent)",
    body: z.object({ to: z.email(), subject: z.string().max(300), body: z.string().max(50_000) }),
    response: Draft,
  },
  youtubeSearch: {
    method: "GET",
    path: "/youtube/search",
    summary: "Search YouTube videos",
    query: z.object({ q: z.string().min(1), max: Limit(25, 5) }),
    response: z.array(VideoSummary),
  },
  youtubeVideo: {
    method: "GET",
    path: "/youtube/videos/:videoId",
    summary: "Get details and statistics for one video",
    params: z.object({ videoId: z.string().min(1) }),
    response: VideoDetails,
  },
  githubRepo: {
    method: "GET",
    path: "/github/repos/:owner/:repo",
    summary: "Get a repository summary",
    params: OwnerRepo,
    response: RepoSummary,
  },
  githubIssues: {
    method: "GET",
    path: "/github/repos/:owner/:repo/issues",
    summary: "List issues of a repository (PRs excluded)",
    params: OwnerRepo,
    query: z.object({ state: z.enum(["open", "closed", "all"]).default("open"), limit: Limit(50, 10) }),
    response: z.array(Issue),
  },
  githubReleases: {
    method: "GET",
    path: "/github/repos/:owner/:repo/releases",
    summary: "List published releases of a repository, newest first",
    params: OwnerRepo,
    query: z.object({ limit: Limit(30, 5), prereleases: QueryBool(true) }),
    response: z.array(Release),
  },
  githubSearch: {
    method: "GET",
    path: "/github/search",
    summary: "Search repositories",
    query: z.object({ q: z.string().min(1), limit: Limit(25, 5) }),
    response: z.array(RepoSummary),
  },
} as const satisfies Record<string, Endpoint>;

export type Contract = typeof contract;
export type EndpointName = keyof Contract;

// ---------- Type helpers used by both server and client ----------
type Part<E, K extends "params" | "query" | "body", Mode extends "in" | "out"> = E extends {
  [P in K]: infer S extends z.ZodType;
}
  ? { [P in K]: Mode extends "in" ? z.input<S> : z.output<S> }
  : unknown;

/** What a client sends (defaults optional, numbers may be strings). */
export type RequestOf<N extends EndpointName> = Part<Contract[N], "params", "in"> &
  Part<Contract[N], "query", "in"> &
  Part<Contract[N], "body", "in">;

/** What the server handler receives after validation (defaults applied). */
export type ParsedRequestOf<N extends EndpointName> = Part<Contract[N], "params", "out"> &
  Part<Contract[N], "query", "out"> &
  Part<Contract[N], "body", "out">;

export type ResponseOf<N extends EndpointName> = z.output<Contract[N]["response"]>;
