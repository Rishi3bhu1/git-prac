import { env } from "./env.js";
import { getGoogleAccessToken, isGoogleConfigured } from "./google-auth.js";
import { ConnectorError, requestJson } from "./http.js";

const BASE = "https://www.googleapis.com/youtube/v3";

export interface VideoSummary {
  videoId: string;
  title: string;
  channelTitle: string;
  publishedAt: string;
  description: string;
  url: string;
}

export interface VideoDetails extends VideoSummary {
  duration: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
}

export function isYouTubeConfigured(): boolean {
  return Boolean(env("YOUTUBE_API_KEY")) || isGoogleConfigured();
}

/** Prefers a simple API key (public data only); otherwise uses the shared Google OAuth token. */
async function youtube<T>(path: string, params: URLSearchParams): Promise<T> {
  const apiKey = env("YOUTUBE_API_KEY");
  const headers: Record<string, string> = {};
  if (apiKey) {
    params.set("key", apiKey);
  } else if (isGoogleConfigured()) {
    headers.authorization = `Bearer ${await getGoogleAccessToken()}`;
  } else {
    throw new ConnectorError("youtube", "Not configured. Set YOUTUBE_API_KEY, or set up Google OAuth.", 503);
  }
  return requestJson<T>("youtube", `${BASE}${path}?${params}`, { headers });
}

interface Snippet {
  title: string;
  channelTitle: string;
  publishedAt: string;
  description: string;
}

export async function searchVideos(input: { query: string; maxResults?: number }): Promise<VideoSummary[]> {
  const data = await youtube<{ items: { id: { videoId: string }; snippet: Snippet }[] }>(
    "/search",
    new URLSearchParams({ part: "snippet", type: "video", q: input.query, maxResults: String(input.maxResults ?? 5) }),
  );
  return data.items.map((item) => ({
    videoId: item.id.videoId,
    title: item.snippet.title,
    channelTitle: item.snippet.channelTitle,
    publishedAt: item.snippet.publishedAt,
    description: item.snippet.description,
    url: `https://www.youtube.com/watch?v=${item.id.videoId}`,
  }));
}

export async function getVideo(input: { videoId: string }): Promise<VideoDetails> {
  const data = await youtube<{
    items: {
      id: string;
      snippet: Snippet;
      contentDetails: { duration: string };
      statistics: { viewCount?: string; likeCount?: string; commentCount?: string };
    }[];
  }>("/videos", new URLSearchParams({ part: "snippet,contentDetails,statistics", id: input.videoId }));

  const item = data.items[0];
  if (!item) throw new ConnectorError("youtube", `Video ${input.videoId} not found.`, 404);
  return {
    videoId: item.id,
    title: item.snippet.title,
    channelTitle: item.snippet.channelTitle,
    publishedAt: item.snippet.publishedAt,
    description: item.snippet.description,
    url: `https://www.youtube.com/watch?v=${item.id}`,
    duration: item.contentDetails.duration,
    viewCount: Number(item.statistics.viewCount ?? 0),
    likeCount: Number(item.statistics.likeCount ?? 0),
    commentCount: Number(item.statistics.commentCount ?? 0),
  };
}
