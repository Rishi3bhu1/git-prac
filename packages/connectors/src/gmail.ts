import { getGoogleAccessToken } from "./google-auth.js";
import { ConnectorError, requestJson } from "./http.js";

const BASE = "https://gmail.googleapis.com/gmail/v1/users/me";

export interface EmailSummary {
  id: string;
  threadId: string;
  from: string;
  subject: string;
  date: string;
  snippet: string;
}

export interface Email extends EmailSummary {
  to: string;
  body: string;
}

export interface Draft {
  draftId: string;
  messageId: string;
}

interface GmailHeader {
  name: string;
  value: string;
}
interface GmailPart {
  mimeType?: string;
  headers?: GmailHeader[];
  body?: { data?: string };
  parts?: GmailPart[];
}
interface GmailMessage {
  id: string;
  threadId: string;
  snippet?: string;
  payload?: GmailPart;
}

async function gmail<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await getGoogleAccessToken();
  return requestJson<T>("gmail", `${BASE}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...init.headers },
  });
}

function header(msg: GmailMessage, name: string): string {
  return msg.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
}

function toSummary(msg: GmailMessage): EmailSummary {
  return {
    id: msg.id,
    threadId: msg.threadId,
    from: header(msg, "From"),
    subject: header(msg, "Subject"),
    date: header(msg, "Date"),
    snippet: msg.snippet ?? "",
  };
}

/** Depth-first search for the first text/plain part (falls back to text/html). */
function extractBody(part: GmailPart | undefined): string {
  if (!part) return "";
  const find = (p: GmailPart, mime: string): string | undefined => {
    if (p.mimeType === mime && p.body?.data) return p.body.data;
    for (const child of p.parts ?? []) {
      const found = find(child, mime);
      if (found) return found;
    }
    return undefined;
  };
  const data = find(part, "text/plain") ?? find(part, "text/html") ?? part.body?.data;
  return data ? Buffer.from(data, "base64url").toString("utf8") : "";
}

/** Search the mailbox using Gmail search syntax, e.g. "from:boss newer_than:7d". */
export async function searchEmails(input: { query?: string; maxResults?: number }): Promise<EmailSummary[]> {
  const params = new URLSearchParams({ maxResults: String(input.maxResults ?? 10) });
  if (input.query) params.set("q", input.query);
  const list = await gmail<{ messages?: { id: string }[] }>(`/messages?${params}`);

  const meta = "format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date";
  const messages = await Promise.all(
    (list.messages ?? []).map((m) => gmail<GmailMessage>(`/messages/${encodeURIComponent(m.id)}?${meta}`)),
  );
  return messages.map(toSummary);
}

export async function getEmail(input: { id: string }): Promise<Email> {
  const msg = await gmail<GmailMessage>(`/messages/${encodeURIComponent(input.id)}?format=full`);
  const body = extractBody(msg.payload);
  return {
    ...toSummary(msg),
    to: header(msg, "To"),
    body: body.length > 20_000 ? `${body.slice(0, 20_000)}\n…[truncated]` : body,
  };
}

/**
 * Creates a draft (it is NOT sent). Drafts are a safe default for AI-driven tools:
 * a human reviews and presses Send in Gmail.
 */
export async function createDraft(input: { to: string; subject: string; body: string }): Promise<Draft> {
  // Header injection guard: a newline in To/Subject would let a caller add arbitrary headers (e.g. Bcc).
  if (/[\r\n]/.test(input.to) || /[\r\n]/.test(input.subject)) {
    throw new ConnectorError("gmail", "`to` and `subject` must not contain line breaks.", 400);
  }
  const subject = `=?UTF-8?B?${Buffer.from(input.subject, "utf8").toString("base64")}?=`;
  const mime = [
    `To: ${input.to}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    input.body,
  ].join("\r\n");

  const draft = await gmail<{ id: string; message: { id: string } }>("/drafts", {
    method: "POST",
    body: JSON.stringify({ message: { raw: Buffer.from(mime, "utf8").toString("base64url") } }),
  });
  return { draftId: draft.id, messageId: draft.message.id };
}
