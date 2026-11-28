import { env } from "./env.js";
import { requestJson } from "./http.js";

const BASE = "https://api.github.com";

export interface RepoSummary {
  fullName: string;
  description: string;
  stars: number;
  forks: number;
  openIssues: number;
  language: string;
  defaultBranch: string;
  url: string;
  updatedAt: string;
}

export interface Issue {
  number: number;
  title: string;
  state: string;
  author: string;
  labels: string[];
  comments: number;
  url: string;
  createdAt: string;
}

export interface Release {
  tag: string;
  name: string;
  author: string;
  prerelease: boolean;
  publishedAt: string;
  url: string;
  notes: string;
}

interface GhRepo {
  full_name: string;
  description: string | null;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  language: string | null;
  default_branch: string;
  html_url: string;
  updated_at: string;
}

/** GitHub needs no setup: anonymous calls work (60/hour). GITHUB_TOKEN only raises the rate limit. */
function github<T>(path: string): Promise<T> {
  const token = env("GITHUB_TOKEN");
  return requestJson<T>("github", `${BASE}${path}`, {
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "mcp-api-playground",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
}

function toRepo(r: GhRepo): RepoSummary {
  return {
    fullName: r.full_name,
    description: r.description ?? "",
    stars: r.stargazers_count,
    forks: r.forks_count,
    openIssues: r.open_issues_count,
    language: r.language ?? "",
    defaultBranch: r.default_branch,
    url: r.html_url,
    updatedAt: r.updated_at,
  };
}

const seg = encodeURIComponent;

export async function getRepo(input: { owner: string; repo: string }): Promise<RepoSummary> {
  return toRepo(await github<GhRepo>(`/repos/${seg(input.owner)}/${seg(input.repo)}`));
}

export async function listIssues(input: {
  owner: string;
  repo: string;
  state?: "open" | "closed" | "all";
  limit?: number;
}): Promise<Issue[]> {
  const params = new URLSearchParams({ state: input.state ?? "open", per_page: String(input.limit ?? 10) });
  const issues = await github<
    {
      number: number;
      title: string;
      state: string;
      user: { login: string } | null;
      labels: ({ name?: string } | string)[];
      comments: number;
      html_url: string;
      created_at: string;
      pull_request?: unknown;
    }[]
  >(`/repos/${seg(input.owner)}/${seg(input.repo)}/issues?${params}`);

  return issues
    .filter((i) => !i.pull_request) // the issues endpoint also returns PRs
    .map((i) => ({
      number: i.number,
      title: i.title,
      state: i.state,
      author: i.user?.login ?? "",
      labels: i.labels.map((l) => (typeof l === "string" ? l : (l.name ?? ""))),
      comments: i.comments,
      url: i.html_url,
      createdAt: i.created_at,
    }));
}

/** Published releases, newest first. Drafts are only visible to repo collaborators, so they never appear here. */
export async function listReleases(input: {
  owner: string;
  repo: string;
  limit?: number;
  includePrereleases?: boolean;
}): Promise<Release[]> {
  const limit = input.limit ?? 5;
  // Over-fetch a little when filtering, so excluding prereleases still tends to fill `limit`.
  const perPage = input.includePrereleases === false ? Math.min(limit * 3, 100) : limit;
  const releases = await github<
    {
      tag_name: string;
      name: string | null;
      author: { login: string } | null;
      prerelease: boolean;
      draft: boolean;
      published_at: string | null;
      html_url: string;
      body: string | null;
    }[]
  >(`/repos/${seg(input.owner)}/${seg(input.repo)}/releases?per_page=${perPage}`);

  return releases
    .filter((r) => !r.draft && (input.includePrereleases !== false || !r.prerelease))
    .slice(0, limit)
    .map((r) => ({
      tag: r.tag_name,
      name: r.name || r.tag_name,
      author: r.author?.login ?? "",
      prerelease: r.prerelease,
      publishedAt: r.published_at ?? "",
      url: r.html_url,
      // Release notes can be huge; keep enough to summarise without flooding an LLM's context.
      notes: truncate(r.body ?? "", 2000),
    }));
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n…[truncated]` : text;
}

export async function searchRepos(input: { query: string; limit?: number }): Promise<RepoSummary[]> {
  const params = new URLSearchParams({ q: input.query, per_page: String(input.limit ?? 5) });
  const data = await github<{ items: GhRepo[] }>(`/search/repositories?${params}`);
  return data.items.map(toRepo);
}
