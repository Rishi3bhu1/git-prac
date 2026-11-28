/**
 * A REST client. It must IMPORT the contract to know what exists:
 *   - endpoint names, URLs and methods are known at compile time
 *   - `call("githubRepo", { params: { owner, repo } })` is fully type-checked
 *   - the developer decided, in code, which endpoint to call and when
 *
 * Start the server first:  pnpm dev:api
 * Then run:                pnpm demo:api
 */
import { contract, type Endpoint, type EndpointName, type RequestOf, type ResponseOf } from "@playground/contracts";

const BASE = process.env.API_URL ?? "http://127.0.0.1:3001";

async function call<N extends EndpointName>(name: N, request: RequestOf<N>): Promise<ResponseOf<N>> {
  const ep: Endpoint = contract[name];
  const req = request as { params?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown };

  const path = ep.path.replace(/:(\w+)/g, (_, key: string) => encodeURIComponent(String(req.params?.[key])));
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(req.query ?? {})) if (v !== undefined) qs.set(k, String(v));

  const res = await fetch(`${BASE}${path}${qs.size ? `?${qs}` : ""}`, {
    method: ep.method,
    headers: req.body ? { "content-type": "application/json" } : undefined,
    body: req.body ? JSON.stringify(req.body) : undefined,
  });
  const json: unknown = await res.json();
  if (!res.ok) throw new Error(`${ep.method} ${path} -> ${res.status} ${JSON.stringify(json)}`);
  return ep.response.parse(json) as ResponseOf<N>;
}

async function show(label: string, fn: () => Promise<unknown>) {
  console.log(`\n=== ${label} ===`);
  try {
    console.dir(await fn(), { depth: 4 });
  } catch (err) {
    console.log("  (skipped)", err instanceof Error ? err.message : err);
  }
}

await show("GitHub: repo", () => call("githubRepo", { params: { owner: "modelcontextprotocol", repo: "typescript-sdk" } }));
await show("GitHub: open issues", () =>
  call("githubIssues", { params: { owner: "modelcontextprotocol", repo: "typescript-sdk" }, query: { limit: 3 } }),
);
await show("GitHub: latest stable releases", () =>
  call("githubReleases", {
    params: { owner: "modelcontextprotocol", repo: "typescript-sdk" },
    query: { limit: 2, prereleases: "false" },
  }),
);
await show("GitHub: search", () => call("githubSearch", { query: { q: "mcp server language:typescript", limit: 3 } }));
await show("YouTube: search", () => call("youtubeSearch", { query: { q: "model context protocol explained", max: 3 } }));
await show("Gmail: latest 3", () => call("gmailSearch", { query: { max: 3 } }));

// Uncomment to see the contract protect you at COMPILE time:
// await call("githubRepo", { params: { owner: "x" } });   // error: property 'repo' is missing
// await call("githubStars", {});                          // error: no such endpoint in the contract
