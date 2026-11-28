import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let loaded = false;

/**
 * Finds the repo-root `.env` by walking up from this file and loads it into process.env.
 * Works whether the code runs from source (tsx) or from a bundle in apps/<x>/dist,
 * and regardless of the working directory (Claude Desktop launches MCP servers from anywhere).
 */
export function loadEnv(): string | undefined {
  if (loaded) return;
  loaded = true;
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, ".env");
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

loadEnv();

export function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}
