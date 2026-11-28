import { env } from "./env.js";
import { ConnectorError, requestJson } from "./http.js";

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";

/** Scopes requested once by `pnpm auth:google`; Gmail and YouTube share one refresh token. */
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/youtube.readonly",
];

export function isGoogleConfigured(): boolean {
  return Boolean(env("GOOGLE_CLIENT_ID") && env("GOOGLE_CLIENT_SECRET") && env("GOOGLE_REFRESH_TOKEN"));
}

let cached: { token: string; expiresAt: number } | undefined;

/**
 * Exchanges the long-lived refresh token for a short-lived (1h) access token, cached in memory.
 * This is the whole "OAuth connector" story at runtime: refresh token in, bearer token out.
 */
export async function getGoogleAccessToken(): Promise<string> {
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const clientId = env("GOOGLE_CLIENT_ID");
  const clientSecret = env("GOOGLE_CLIENT_SECRET");
  const refreshToken = env("GOOGLE_REFRESH_TOKEN");
  if (!clientId || !clientSecret || !refreshToken) {
    throw new ConnectorError(
      "google",
      "Not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env, then run `pnpm auth:google`.",
      503,
    );
  }

  const data = await requestJson<{ access_token: string; expires_in: number }>("google", GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });

  cached = { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
  return cached.token;
}
