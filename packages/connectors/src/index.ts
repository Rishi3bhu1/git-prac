/**
 * Connectors = the code that actually talks to Gmail, YouTube and GitHub.
 *
 * Both apps import this same package:
 *   - apps/api-server wraps these functions in REST endpoints (with a fixed contract)
 *   - apps/mcp-server wraps these functions in MCP tools (discovered at runtime)
 * So the difference you are studying is ONLY the layer on top, not the integration itself.
 */
import { env } from "./env.js";
import { isGoogleConfigured } from "./google-auth.js";
import { isYouTubeConfigured } from "./youtube.js";

export * as gmail from "./gmail.js";
export * as youtube from "./youtube.js";
export * as github from "./github.js";
export type { Email, EmailSummary, Draft } from "./gmail.js";
export type { VideoSummary, VideoDetails } from "./youtube.js";
export type { RepoSummary, Issue, Release } from "./github.js";
export { ConnectorError } from "./http.js";
export { env, loadEnv } from "./env.js";

export interface ConnectorStatus {
  gmail: { configured: boolean; hint?: string };
  youtube: { configured: boolean; hint?: string };
  github: { configured: true; authenticated: boolean };
}

export function connectorStatus(): ConnectorStatus {
  const google = isGoogleConfigured();
  return {
    gmail: google ? { configured: true } : { configured: false, hint: "Set Google OAuth vars and run `pnpm auth:google`." },
    youtube: isYouTubeConfigured()
      ? { configured: true }
      : { configured: false, hint: "Set YOUTUBE_API_KEY or Google OAuth vars." },
    github: { configured: true, authenticated: Boolean(env("GITHUB_TOKEN")) },
  };
}
