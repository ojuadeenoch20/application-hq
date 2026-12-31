import type { FetchFn } from "./oauth";
import type { EmailMetadata } from "./types";

/**
 * Minimal Gmail REST client — metadata only.
 *
 * `format=metadata` with explicit `metadataHeaders` means Google returns
 * headers + snippet and NOT the message body. We never request
 * `format=full`/`raw`, so full bodies never reach this server at all.
 */

const API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";

/**
 * Server-side search narrowing to likely recruiting mail, so we scan far
 * fewer messages. The rules parser still makes the final call per email.
 */
export function buildRecruitingQuery(daysBack = 15): string {
  const days = [15, 30, 90].includes(daysBack) ? daysBack : 15;
  const terms = [
    '"application received"',
    '"thank you for applying"',
    '"online assessment"',
    '"coding challenge"',
    '"interview invitation"',
    '"invite you to interview"',
    '"offer letter"',
    '"pleased to offer"',
    '"not moving forward"',
    '"move forward with other candidates"',
    "application",
    "interview",
    "assessment",
  ].join(" OR ");
  return `newer_than:${days}d -category:promotions -category:social (${terms})`;
}

async function gmailFetch<T>(
  accessToken: string,
  path: string,
  fetchFn: FetchFn,
): Promise<T> {
  const response = await fetchFn(`${API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    // Status only; response bodies can echo request details.
    throw new Error(`Gmail API request failed (${response.status}).`);
  }
  return (await response.json()) as T;
}

export interface GmailProfile {
  emailAddress: string;
  messagesTotal?: number;
}

export async function getProfile(args: {
  accessToken: string;
  fetchFn?: FetchFn;
}): Promise<GmailProfile> {
  return gmailFetch<GmailProfile>(
    args.accessToken,
    "/profile",
    args.fetchFn ?? fetch,
  );
}

interface ListResponse {
  messages?: { id: string; threadId: string }[];
  nextPageToken?: string;
  resultSizeEstimate?: number;
}

export async function listMessageIds(args: {
  accessToken: string;
  query?: string;
  maxResults?: number;
  pageToken?: string;
  fetchFn?: FetchFn;
}): Promise<{ ids: string[]; nextPageToken: string | null }> {
  const params = new URLSearchParams({
    q: args.query ?? buildRecruitingQuery(),
    maxResults: String(Math.min(100, Math.max(1, args.maxResults ?? 50))),
  });
  if (args.pageToken) params.set("pageToken", args.pageToken);
  const data = await gmailFetch<ListResponse>(
    args.accessToken,
    `/messages?${params.toString()}`,
    args.fetchFn ?? fetch,
  );
  return {
    ids: (data.messages ?? []).map((m) => m.id),
    nextPageToken: data.nextPageToken ?? null,
  };
}

interface MessageResponse {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: {
    headers?: { name: string; value: string }[];
  };
}

/** Map a Gmail metadata response to our EmailMetadata (no body fields). */
export function toEmailMetadata(message: MessageResponse): EmailMetadata {
  const headers = new Map(
    (message.payload?.headers ?? []).map((h) => [
      h.name.toLowerCase(),
      h.value,
    ]),
  );
  const internal = message.internalDate
    ? Number(message.internalDate)
    : Number.NaN;
  const headerDate = headers.get("date");
  const receivedAt = Number.isFinite(internal)
    ? new Date(internal).toISOString()
    : headerDate && !Number.isNaN(Date.parse(headerDate))
      ? new Date(headerDate).toISOString()
      : new Date().toISOString();
  return {
    gmailMessageId: message.id,
    threadId: message.threadId ?? null,
    from: headers.get("from") ?? "",
    subject: headers.get("subject") ?? "",
    snippet: (message.snippet ?? "").slice(0, 500),
    receivedAt,
    labelIds: message.labelIds ?? [],
  };
}

export async function getMessageMetadata(args: {
  accessToken: string;
  messageId: string;
  fetchFn?: FetchFn;
}): Promise<EmailMetadata> {
  const params = new URLSearchParams({ format: "metadata" });
  for (const header of ["From", "Subject", "Date"]) {
    params.append("metadataHeaders", header);
  }
  const data = await gmailFetch<MessageResponse>(
    args.accessToken,
    `/messages/${encodeURIComponent(args.messageId)}?${params.toString()}`,
    args.fetchFn ?? fetch,
  );
  return toEmailMetadata(data);
}

/** List + fetch metadata for up to `maxResults` recruiting messages. */
export async function fetchRecruitingEmails(args: {
  accessToken: string;
  maxResults?: number;
  daysBack?: number;
  fetchFn?: FetchFn;
}): Promise<EmailMetadata[]> {
  const fetchFn = args.fetchFn ?? fetch;
  const { ids } = await listMessageIds({
    accessToken: args.accessToken,
    query: buildRecruitingQuery(args.daysBack ?? 15),
    maxResults: args.maxResults ?? 50,
    fetchFn,
  });
  const emails: EmailMetadata[] = [];
  for (const id of ids) {
    // Sequential on purpose: gentle on Gmail quota, and sync volumes are
    // small (tens of messages). A single bad message shouldn't fail sync.
    try {
      emails.push(
        await getMessageMetadata({
          accessToken: args.accessToken,
          messageId: id,
          fetchFn,
        }),
      );
    } catch {
      continue;
    }
  }
  return emails;
}
