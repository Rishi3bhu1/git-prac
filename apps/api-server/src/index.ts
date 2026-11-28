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
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { routePath } from "hono/route";
import { secureHeaders } from "hono/secure-headers";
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

// CORS so browser clients on other origins can call the API.
app.use("*", cors({ origin: env("CORS_ORIGIN") ?? "*" }));
app.use("*", secureHeaders());

// Reject oversized request bodies before they're parsed (MAX_BODY_BYTES, default 1 MB).
app.use(
  "*",
  bodyLimit({
    maxSize: Number(env("MAX_BODY_BYTES") ?? 1024 * 1024),
    onError: (c) => c.json({ error: "Request body too large" }, 413),
  }),
);

// Request id + timing log for every request.
let requestCounter = 0;
app.use("*", async (c, next) => {
  const id = c.req.header("x-request-id") ?? `req-${Date.now().toString(36)}-${(++requestCounter).toString(36)}`;
  const started = performance.now();
  c.header("x-request-id", id);
  await next();
  const ms = (performance.now() - started).toFixed(1);
  c.header("x-response-time", `${ms}ms`);
  console.log(`[api-server] ${id} ${c.req.method} ${c.req.path} -> ${c.res.status} (${ms}ms)`);
  recordMetric(`${c.req.method} ${routePath(c)}`, c.res.status, Number(ms));
});

/** Per-route request counters, exposed at GET /metrics. */
type RouteMetric = { count: number; errors: number; totalMs: number; maxMs: number };
const metrics = new Map<string, RouteMetric>();

function recordMetric(route: string, status: number, ms: number): void {
  const m = metrics.get(route) ?? { count: 0, errors: 0, totalMs: 0, maxMs: 0 };
  m.count++;
  if (status >= 400) m.errors++;
  m.totalMs += ms;
  m.maxMs = Math.max(m.maxMs, ms);
  metrics.set(route, m);
}

/** Fixed-window rate limit per client (RATE_LIMIT requests per minute, 0 disables). */
const RATE_LIMIT = Number(env("RATE_LIMIT") ?? 120);
const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map<string, { windowStart: number; count: number }>();

// Drop expired rate-limit buckets and cache entries so memory doesn't grow forever.
setInterval(() => {
  const now = Date.now();
  for (const [key, b] of rateBuckets) if (now - b.windowStart >= RATE_WINDOW_MS) rateBuckets.delete(key);
  for (const [key, entry] of cache) if (entry.expires < now) cache.delete(key);
}, RATE_WINDOW_MS).unref();

app.use("*", async (c, next) => {
  if (RATE_LIMIT <= 0) return next();
  const client = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const now = Date.now();
  let bucket = rateBuckets.get(client);
  if (!bucket || now - bucket.windowStart >= RATE_WINDOW_MS) {
    bucket = { windowStart: now, count: 0 };
    rateBuckets.set(client, bucket);
  }
  bucket.count++;
  const remaining = Math.max(0, RATE_LIMIT - bucket.count);
  c.header("x-ratelimit-limit", String(RATE_LIMIT));
  c.header("x-ratelimit-remaining", String(remaining));
  if (bucket.count > RATE_LIMIT) {
    const retryAfter = Math.ceil((bucket.windowStart + RATE_WINDOW_MS - now) / 1000);
    c.header("retry-after", String(retryAfter));
    return c.json({ error: "Too many requests", retryAfterSeconds: retryAfter }, 429);
  }
  return next();
});

/** Resets all route metrics. */
app.post("/metrics/reset", (c) => {
  const routes = metrics.size;
  metrics.clear();
  return c.json({ reset: routes });
});

app.get("/metrics", (c) =>
  c.json(
    Object.fromEntries(
      [...metrics].map(([route, m]) => [
        route,
        { ...m, avgMs: Number((m.totalMs / m.count).toFixed(1)), totalMs: Math.round(m.totalMs) },
      ]),
    ),
  ),
);

/** Tiny in-memory TTL cache for GET endpoints, so repeated lookups don't hit upstream APIs. */
const CACHE_TTL_MS = Number(env("CACHE_TTL_MS") ?? 30_000);
const CACHE_MAX_ENTRIES = 500;
const cache = new Map<string, { expires: number; value: unknown }>();

function cacheGet(key: string): unknown | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (hit.expires < Date.now()) {
    cache.delete(key);
    return undefined;
  }
  return hit.value;
}

function cacheSet(key: string, value: unknown): void {
  if (CACHE_TTL_MS <= 0) return;
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
}

// Wire every contract entry to a route: validate input -> call handler -> validate output.
for (const name of Object.keys(contract) as EndpointName[]) {
  const ep: Endpoint = contract[name];
  app.on(ep.method, ep.path, async (c) => {
    const cacheKey = ep.method === "GET" ? `${name}:${c.req.url}` : undefined;
    if (cacheKey) {
      const cached = cacheGet(cacheKey);
      if (cached !== undefined) {
        c.header("x-cache", "HIT");
        return c.json(cached as object);
      }
    }

    const req: Record<string, unknown> = {};
    if (ep.params) req.params = ep.params.parse(c.req.param());
    if (ep.query) req.query = ep.query.parse(c.req.query());
    if (ep.body) req.body = ep.body.parse(await c.req.json().catch(() => ({})));

    const handler = handlers[name] as (r: unknown) => Promise<unknown>;
    const result = ep.response.parse(await handler(req));
    if (cacheKey) {
      cacheSet(cacheKey, result);
      c.header("x-cache", "MISS");
    }
    return c.json(result as object);
  });
}

/** Drops every cached response. */
app.post("/cache/clear", (c) => {
  const cleared = cache.size;
  cache.clear();
  return c.json({ cleared });
});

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

/** Liveness probe: cheap, no connector calls. */
app.get("/health", (c) =>
  c.json({ ok: true, uptime: Math.round(process.uptime()), cacheEntries: cache.size, cacheTtlMs: CACHE_TTL_MS }),
);

app.notFound((c) => c.json({ error: `No route for ${c.req.method} ${c.req.path}`, hint: "GET / lists all endpoints" }, 404));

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
const server = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => {
  console.log(`[api-server] REST API on http://127.0.0.1:${port}  (GET / lists the contract)`);
});

// Graceful shutdown: stop accepting connections, then exit.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log(`[api-server] ${signal} received, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5_000).unref();
  });
}

