/**
 * The REST API. Every route comes from @playground/contracts.
 *
 * Try deleting one entry from `handlers` below: TypeScript refuses to compile, because the
 * contract promises that endpoint to clients. Try returning a wrong field: same thing.
 * That compile-time guarantee is the upside of contracts; the cost is that any change means
 * updating the contract, the server and every client in lock-step.
 */
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import {
  contract,
  type Endpoint,
  type EndpointName,
  type ParsedRequestOf,
  type ResponseOf,
} from "@playground/contracts";
import { ConnectorError, connectorStatus, env, github, gmail, youtube } from "@playground/connectors";

type Handlers = { [N in EndpointName]: (req: ParsedRequestOf<N>) => Promise<ResponseOf<N>> };

const handlers: Handlers = {
  gmailSearch: ({ query }) => gmail.searchEmails({ query: query.q, maxResults: query.max }),
  gmailGet: ({ params }) => gmail.getEmail({ id: params.id }),
  gmailCreateDraft: ({ body }) => gmail.createDraft(body),
  youtubeSearch: ({ query }) => youtube.searchVideos({ query: query.q, maxResults: query.max }),
  youtubeVideo: ({ params }) => youtube.getVideo({ videoId: params.videoId }),
  githubRepo: ({ params }) => github.getRepo(params),
  githubIssues: ({ params, query }) => github.listIssues({ ...params, ...query }),
  githubReleases: ({ params, query }) =>
    github.listReleases({ ...params, limit: query.limit, includePrereleases: query.prereleases }),
  githubSearch: ({ query }) => github.searchRepos({ query: query.q, limit: query.limit }),
};

const app = new Hono();

// Wire every contract entry to a route: validate input -> call handler -> validate output.
for (const name of Object.keys(contract) as EndpointName[]) {
  const ep: Endpoint = contract[name];
  app.on(ep.method, ep.path, async (c) => {
    const req: Record<string, unknown> = {};
    if (ep.params) req.params = ep.params.parse(c.req.param());
    if (ep.query) req.query = ep.query.parse(c.req.query());
    if (ep.body) req.body = ep.body.parse(await c.req.json().catch(() => ({})));

    const handler = handlers[name] as (r: unknown) => Promise<unknown>;
    const result = await handler(req);
    return c.json(ep.response.parse(result) as object);
  });
}

/** Publishes the contract as JSON Schema — the moral equivalent of serving an openapi.json. */
app.get("/", (c) =>
  c.json({
    name: "connectors-playground REST API",
    status: connectorStatus(),
    endpoints: Object.entries(contract).map(([name, ep]: [string, Endpoint]) => ({
      name,
      method: ep.method,
      path: ep.path,
      summary: ep.summary,
      params: ep.params && z.toJSONSchema(ep.params, { io: "input" }),
      query: ep.query && z.toJSONSchema(ep.query, { io: "input" }),
      body: ep.body && z.toJSONSchema(ep.body, { io: "input" }),
      response: z.toJSONSchema(ep.response),
    })),
  }),
);

app.onError((err, c) => {
  if (err instanceof z.ZodError) return c.json({ error: "Invalid request", issues: err.issues }, 400);
  if (err instanceof ConnectorError) {
    const status = (err.status >= 400 && err.status < 600 ? err.status : 502) as ContentfulStatusCode;
    return c.json({ error: err.message }, status);
  }
  console.error(err);
  return c.json({ error: "Internal error" }, 500);
});

const port = Number(env("API_PORT") ?? 3001);
serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => {
  console.log(`[api-server] REST API on http://127.0.0.1:${port}  (GET / lists the contract)`);
});

