# How MCP works — and how it differs from a REST API

## 0. One correction up front

> "APIs have contracts, MCP doesn't."

Not quite. **Both have a contract.** MCP tools have names and JSON Schemas for their inputs, just like REST endpoints. The real difference is **when** the contract is agreed and **who reads it**:

| | REST API | MCP |
|---|---|---|
| When the contract is known | Build time (the client imports it / generates code from OpenAPI) | Run time (the client asks `tools/list` after connecting) |
| Who reads the contract | A developer, who writes code against it | An LLM, which reads names + descriptions + schemas |
| Who decides which call to make | The developer, hard-coded | The LLM, at the moment it needs it |
| What the protocol itself standardises | Nothing — every API invents its own URLs, auth and shapes | Everything around the tools: handshake, discovery, call format, errors |

So MCP isn't "no contract". It's a **standard way to publish and discover contracts at runtime**, which is what lets one AI app use thousands of servers it has never seen before.

---

## 1. The three layers in this repo

```
            ┌──────────────────────────┐        ┌──────────────────────────┐
 caller →   │ api-client (typed code)  │        │ Claude / mcp-client (LLM)│
            └────────────┬─────────────┘        └────────────┬─────────────┘
                         │ HTTP GET /github/repos/x/y          │ JSON-RPC tools/call github_repo
            ┌────────────▼─────────────┐        ┌────────────▼─────────────┐
 adapter →  │ api-server  + contracts  │        │ mcp-server (tools)       │
            └────────────┬─────────────┘        └────────────┬─────────────┘
                         └──────────────┬────────────────────┘
                          ┌─────────────▼──────────────┐
 connector →              │ packages/connectors        │  ← identical code for both
                          │ gmail.ts youtube.ts github.ts │
                          └─────────────┬──────────────┘
                                        │ HTTPS + OAuth / API key / token
                               Gmail API · YouTube API · GitHub API
```

**A "connector" is just code that talks to a third-party API with the right credentials.** That part is the same whether you expose it via REST or MCP — see `packages/connectors`. What changes is only the adapter layer on top.

---

## 2. The REST way (`apps/api-server`, `apps/api-client`, `packages/contracts`)

1. Someone writes the contract: `GET /github/repos/:owner/:repo` returns `{ fullName, stars, ... }` (`packages/contracts/src/index.ts`).
2. The server implements it. TypeScript fails the build if an endpoint is missing or returns the wrong shape (`handlers` in `apps/api-server/src/index.ts`).
3. The client imports the same contract and gets typed calls: `call("githubRepo", { params: { owner, repo } })`.
4. A developer decides, in code, *when* to call which endpoint.

On the wire:

```http
GET /github/repos/modelcontextprotocol/typescript-sdk HTTP/1.1

HTTP/1.1 200 OK
{"fullName":"modelcontextprotocol/typescript-sdk","stars":13719, ...}
```

**Strengths:** compile-time safety, predictable, fast, cacheable, great for app-to-app integration.
**Cost:** every change ripples through contract → server → every client. A client can only use what it was coded for.

Experiment: rename `stars` to `stargazers` in the contract and run `pnpm typecheck` — watch both server and client break.

---

## 3. The MCP way (`apps/mcp-server`, `apps/mcp-client`)

MCP = **Model Context Protocol**: JSON-RPC 2.0 messages between a **client** (inside an AI app — the "host" like Claude Desktop) and a **server** (your code that wraps connectors).

### 3.1 The conversation, message by message

Run `pnpm demo:mcp` and this is what happens:

**① Handshake** — agree on protocol version and capabilities
```json
→ {"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"playground-cli","version":"0.1.0"}}}
← {"jsonrpc":"2.0","id":0,"result":{"protocolVersion":"2025-11-25","capabilities":{"tools":{},"resources":{},"prompts":{}},"serverInfo":{"name":"connectors-playground","version":"0.1.0"}}}
→ {"jsonrpc":"2.0","method":"notifications/initialized"}
```

**② Discovery** — "what can you do?" (this is the contract, delivered at runtime)
```json
→ {"jsonrpc":"2.0","id":1,"method":"tools/list"}
← {"jsonrpc":"2.0","id":1,"result":{"tools":[
    {"name":"github_repo",
     "description":"Get stars, forks, open issue count, language and description of a public GitHub repository.",
     "inputSchema":{"type":"object","properties":{"owner":{"type":"string"},"repo":{"type":"string"}},"required":["owner","repo"]},
     "annotations":{"readOnlyHint":true}},
    ... ]}}
```

**③ The host gives that list to the LLM.** The user asks *"how popular is the MCP TypeScript SDK?"*. The model reads the descriptions and replies "I want to call `github_repo` with `{owner:"modelcontextprotocol", repo:"typescript-sdk"}`".

**④ Call**
```json
→ {"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"github_repo","arguments":{"owner":"modelcontextprotocol","repo":"typescript-sdk"}}}
← {"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"{\"fullName\":\"modelcontextprotocol/typescript-sdk\",\"stars\":13719,...}"}]}}
```

**⑤ The host feeds the result back to the LLM**, which writes the answer for the user.

Errors from the connector come back as `"isError": true` results (not protocol errors), so the LLM can read them and react — e.g. "Gmail isn't configured; run `pnpm auth:google`".

### 3.2 Why the description matters so much

In REST, a bad endpoint name costs a developer five minutes. In MCP, the **description is the documentation the model reasons over**. Compare:

- ❌ `"description": "search"`
- ✅ `"Search the user's Gmail inbox. Supports Gmail search operators like from:alice, is:unread, newer_than:7d ... Use gmail_read with an id to get the full body."`

The second tells the model *what syntax works* and *which tool to chain next*. Writing tool descriptions is a big part of building a good MCP server.

### 3.3 The three primitives (all in `apps/mcp-server/src/server.ts`)

| Primitive | Controlled by | Example here |
|---|---|---|
| **Tools** | The model decides to call them | `gmail_search`, `youtube_search`, `github_issues`, … |
| **Resources** | The app/user attaches them as context | `playground://connectors/status` |
| **Prompts** | The user picks them (e.g. as a slash command) | `inbox-digest` |

### 3.4 Transports: same server, different pipe

- **stdio** (`src/stdio.ts`): the client *launches* your server as a child process and writes JSON-RPC to its stdin. Used for local servers (Claude Desktop config). This is why MCP servers must log to **stderr** — stdout is the protocol.
- **Streamable HTTP** (`src/http.ts`): the client POSTs JSON-RPC to `/mcp`. Used for remote servers. In production this sits behind **OAuth 2.1** as defined by the MCP spec.

---

## 4. How "connectors" plug into MCP in the real world

When you click "Connect Gmail" in Claude.ai, under the hood it's this same picture:

1. Someone runs an **MCP server** that wraps the Gmail API (like our `gmail.ts` + `server.ts`).
2. **Auth** happens between the user and that server (OAuth) — the LLM never sees your password or tokens. In this repo, `pnpm auth:google` plays that role and the token lives only in `.env` on the server side.
3. Claude's MCP client connects, calls `tools/list`, and the tools become available to the model.

So "connector" in product language usually means *an MCP server + its auth setup*. Without MCP, each AI app would need its own custom Gmail integration with its own contract — that's the N×M problem MCP solves (N AI apps × M services → N + M implementations).

---

## 5. When to use which

| Use a REST API (contract) when… | Use MCP when… |
|---|---|
| Your own frontend/backend/mobile app calls the service | An LLM/agent should decide what to call |
| You need strict typing, versioning, caching, high throughput | You want one integration usable by Claude, Cursor, VS Code, etc. |
| The workflow is fixed and known in advance | The workflow is open-ended ("help me with my inbox") |

They're not rivals: many MCP servers are a thin layer over a REST API — exactly like this repo, where both sit on the same connectors.

---

## 6. Exercises

1. **Add a tool without touching any client.** Add `github_user` (GET `/users/{username}`) to `connectors/github.ts` and register it in `mcp-server/src/server.ts`. Run `pnpm demo:mcp` — it shows up. Now try adding the same to the REST side and count the files you touch.
2. **Break a description.** Change `gmail_search`'s description to just `"search"`, reconnect Claude, ask about your inbox. Does it still pick the right tool and query syntax?
3. **Watch the wire.** Run `pnpm inspect:mcp`, call `youtube_search`, and find the `tools/call` request in the history panel.
4. **Contract break.** Rename a field in `packages/contracts` and run `pnpm typecheck` — then do the equivalent rename in a connector and note that MCP clients don't fail to compile; the LLM just reads the new field name.
5. **Add a 4th connector** (e.g. weather via the free Open-Meteo API) to `packages/connectors`, then expose it both ways.
