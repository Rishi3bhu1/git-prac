# MCP vs REST API — connectors playground

A Turborepo that connects **Gmail, YouTube and GitHub** two different ways, so you can compare them side by side:

| | REST API (`apps/api-server`) | MCP server (`apps/mcp-server`) |
|---|---|---|
| Who calls it | Code a developer wrote | An AI app (Claude, Cursor…) or any MCP client |
| How the caller learns what exists | Imports a **contract** at build time (`packages/contracts`) | Asks the server at **runtime** (`tools/list`) |
| Who decides what to call | The developer, in code | The LLM, by reading tool descriptions |
| Adding a capability | Change contract + server + every client | Change the server; clients pick it up on reconnect |

👉 Read **[docs/LEARN.md](docs/LEARN.md)** for the concepts, then come back here to run things.

## Layout

```
apps/
  api-server/     REST API (Hono) — routes generated from the contract        :3001
  api-client/     Typed REST client — imports the contract
  mcp-server/     MCP server — tools/resources/prompts, stdio + HTTP          :3002
  mcp-client/     Generic MCP client — knows nothing, discovers everything
packages/
  connectors/     The actual Gmail / YouTube / GitHub code (plain fetch, no SDKs) — shared by both
  contracts/      The REST contract (zod schemas). Only the REST side uses it.
```

## Quick start (no accounts needed — GitHub works anonymously)

```bash
pnpm install
```

```bash
pnpm demo:mcp
```

That starts the MCP server as a child process, lists its tools and calls `github_repo`. Then try the REST side in two terminals:

```bash
pnpm dev:api
```

```bash
pnpm demo:api
```

Open http://127.0.0.1:3001/ to see the published contract as JSON Schema.

Gmail and YouTube return a clear "Not configured" error until you do the setup below.

---

## What you need to do

### 1. Create your `.env`

```bash
cp .env.example .env
```

### 2. Google setup (Gmail + YouTube) — ~10 minutes, free

1. Go to https://console.cloud.google.com/ and **create a project** (any name).
2. **APIs & Services → Library**: enable **Gmail API** and **YouTube Data API v3**.
3. **Google Auth Platform → Branding / Audience** (the "OAuth consent screen"):
   - User type **External**, fill in app name + your email.
   - Under **Audience → Test users**, add **your own Gmail address**. (While the app is in "Testing", only test users can sign in.)
4. **Google Auth Platform → Clients → Create client** → type **Desktop app**. Copy the **Client ID** and **Client secret** into `.env` as `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.
5. Run the one-time consent flow:
   ```bash
   pnpm auth:google
   ```
   Open the printed URL, choose your account, accept the warning "Google hasn't verified this app" (it's your own app), and allow. The script saves `GOOGLE_REFRESH_TOKEN` into `.env` for you.

Things to know:
- In **Testing** mode Google expires refresh tokens after **7 days**. When Gmail starts failing with `invalid_grant`, just run `pnpm auth:google` again.
- Scopes requested: read Gmail, create drafts (never sends), read YouTube. See `packages/connectors/src/google-auth.ts`.
- **Optional:** for YouTube only, you can skip OAuth: **APIs & Services → Credentials → Create credentials → API key**, restrict it to *YouTube Data API v3*, put it in `YOUTUBE_API_KEY`.

### 3. GitHub (optional)

Works without anything (60 requests/hour). For 5000/hour, create a **fine-grained token** at https://github.com/settings/personal-access-tokens with *Public repositories (read-only)* and put it in `GITHUB_TOKEN`.

### 4. Connect the MCP server to a real AI client

Build the bundle once (and after changing server code):

```bash
pnpm build
```

**Claude Code:**

```bash
claude mcp add connectors -- node R:/DEVELOPEMENT/mcp-api/apps/mcp-server/dist/stdio.js
```

**Claude Desktop** — Settings → Developer → Edit Config, add:

```json
{
  "mcpServers": {
    "connectors": {
      "command": "node",
      "args": ["R:/DEVELOPEMENT/mcp-api/apps/mcp-server/dist/stdio.js"]
    }
  }
}
```

Restart Claude Desktop and ask: *"What are the open issues on vercel/turborepo?"* or *"Summarise my unread emails from this week"* — then watch which tools it picks. Nobody wrote code telling it to call `github_issues`; it read the description.

**Over HTTP instead of stdio** (the way remote MCP servers work):

```bash
pnpm dev:mcp-http
```

```bash
claude mcp add --transport http connectors-http http://127.0.0.1:3002/mcp
```

### 5. Poke at the protocol yourself

```bash
pnpm inspect:mcp
```

Opens the official **MCP Inspector** in your browser: click through tools/resources/prompts and see the raw JSON-RPC messages.

## Commands

| Command | What it does |
|---|---|
| `pnpm demo:mcp [tool] [json]` | Spawn MCP server over stdio, list everything, call a tool. e.g. `pnpm demo:mcp youtube_search '{"query":"turborepo"}'` |
| `pnpm demo:api` | Call the REST API through the typed client (needs `pnpm dev:api` running) |
| `pnpm dev` | Run REST API (:3001) and MCP HTTP server (:3002) together |
| `pnpm typecheck` | Typecheck every package via Turborepo |
| `pnpm build` | Bundle the MCP server into `apps/mcp-server/dist` |
| `pnpm auth:google` | One-time Google consent → refresh token in `.env` |

To use the MCP demo client over HTTP in PowerShell: `$env:MCP_URL="http://127.0.0.1:3002/mcp"; pnpm demo:mcp`

## Security notes

- Both servers bind to `127.0.0.1` and have **no auth** — fine for learning on your machine, not for deploying. A real remote MCP server must use the OAuth 2.1 flow from the MCP spec; a real REST API needs auth too.
- `.env` holds a token that can read your Gmail. It's git-ignored; never commit or share it.
- The Gmail connector only creates **drafts**. Giving an LLM a "send email" tool is a real risk (prompt injection in an incoming email could make it send mail), which is why it isn't included.
