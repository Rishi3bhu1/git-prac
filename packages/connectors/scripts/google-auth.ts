/**
 * One-time Google consent flow: `pnpm auth:google`
 *
 * 1. Starts a tiny server on http://127.0.0.1:53682
 * 2. Prints a Google consent URL; you open it, pick your account, click Allow
 * 3. Google redirects back with a one-time `code`, which we exchange for a REFRESH TOKEN
 * 4. The refresh token is written into the repo-root .env as GOOGLE_REFRESH_TOKEN
 *
 * After that, both apps mint short-lived access tokens on their own (see src/google-auth.ts).
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { env, loadEnv } from "../src/env.js";
import { GOOGLE_AUTH_URL, GOOGLE_SCOPES, GOOGLE_TOKEN_URL } from "../src/google-auth.js";

const PORT = 53682;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;

const envPath = loadEnv();
const clientId = env("GOOGLE_CLIENT_ID");
const clientSecret = env("GOOGLE_CLIENT_SECRET");
if (!envPath || !clientId || !clientSecret) {
  console.error("Missing .env or GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET. Copy .env.example to .env and fill them in first.");
  process.exit(1);
}

const state = randomBytes(16).toString("hex");
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");

const authUrl = `${GOOGLE_AUTH_URL}?${new URLSearchParams({
  client_id: clientId,
  redirect_uri: REDIRECT_URI,
  response_type: "code",
  scope: GOOGLE_SCOPES.join(" "),
  access_type: "offline", // => we get a refresh token
  prompt: "consent", // => Google re-issues the refresh token even if you consented before
  state,
  code_challenge: challenge,
  code_challenge_method: "S256",
})}`;

function saveToEnv(key: string, value: string) {
  const path = envPath!;
  const content = existsSync(path) ? readFileSync(path, "utf8") : "";
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, "m");
  writeFileSync(path, re.test(content) ? content.replace(re, line) : `${content.trimEnd()}\n${line}\n`);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  if (url.pathname !== "/callback") {
    res.writeHead(404).end();
    return;
  }
  const code = url.searchParams.get("code");
  if (url.searchParams.get("state") !== state || !code) {
    res.writeHead(400).end(`Auth failed: ${url.searchParams.get("error") ?? "bad state"}`);
    return;
  }

  try {
    const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT_URI,
        grant_type: "authorization_code",
      }),
    });
    const data = (await tokenRes.json()) as { refresh_token?: string; error_description?: string };
    if (!tokenRes.ok || !data.refresh_token) throw new Error(data.error_description ?? "No refresh_token returned");

    saveToEnv("GOOGLE_REFRESH_TOKEN", data.refresh_token);
    res.writeHead(200, { "content-type": "text/plain" }).end("Done! You can close this tab.");
    console.log(`\nSaved GOOGLE_REFRESH_TOKEN to ${envPath}. Gmail and YouTube connectors are ready.`);
  } catch (err) {
    res.writeHead(500).end("Token exchange failed, see terminal.");
    console.error("Token exchange failed:", err);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("Open this URL in your browser and approve access:\n");
  console.log(authUrl);
  console.log(`\nWaiting for Google to redirect to ${REDIRECT_URI} ...`);
});
