// Search across every chat's title and messages (`sessions.searchHistory`).
import type { ArgosClient } from "./argos";

type SessionHit = { kind: "session"; sessionId: string; title: string; projectDir: string | null; updatedAt: number };
type MessageHit = {
  kind: "message";
  sessionId: string;
  messageId: string;
  title: string;
  role: "user" | "assistant";
  snippet: string;
  updatedAt: number;
};
export type SearchHit = SessionHit | MessageHit;

/** One chat in the results: its title and the best matching lines in it. */
export type SearchResult = {
  sessionId: string;
  title: string;
  projectDir: string | null;
  updatedAt: number;
  /** Up to `MAX_SNIPPETS` matching messages, best first. */
  snippets: Array<{ role: "user" | "assistant"; text: string }>;
};

const MAX_SNIPPETS = 2;
/** The server caps results at 50 hits. */
const SEARCH_LIMIT = 50;

/** Groups hits by chat in the order the server ranked them. */
export function groupHits(hits: Array<SearchHit>): Array<SearchResult> {
  const byId = new Map<string, SearchResult>();
  for (const hit of hits) {
    let result = byId.get(hit.sessionId);
    if (!result) {
      result = {
        sessionId: hit.sessionId,
        title: hit.title,
        projectDir: hit.kind === "session" ? hit.projectDir : null,
        updatedAt: hit.updatedAt,
        snippets: [],
      };
      byId.set(hit.sessionId, result);
    }
    if (hit.kind === "session") {
      result.projectDir = hit.projectDir;
    } else if (result.snippets.length < MAX_SNIPPETS) {
      result.snippets.push({ role: hit.role, text: cleanSnippet(hit.snippet) });
    }
    result.updatedAt = Math.max(result.updatedAt, hit.updatedAt);
  }
  return [...byId.values()];
}

/**
 * One readable line of a snippet. The server cuts snippets from stored content, which is JSON
 * for most messages (`{"text": …}`, assistant blocks), so keys, quotes and braces are dropped.
 */
export function cleanSnippet(snippet: string): string {
  return snippet
    .replaceAll(/"(type|status|id|name)"\s*:\s*"[^"]*"/g, "")
    .replaceAll(/([{,])\s*,/g, "$1 ")
    .replaceAll(/"(type|content|text|status|timestamp|files|id|name|params|tool_call)"\s*:\s*/g, "")
    .replaceAll(String.raw`\n`, " ")
    .replaceAll(/"\s*,\s*/g, " ")
    .replaceAll(/[{}[\]"\\]/g, "")
    .replaceAll(/\s+/g, " ")
    .trim();
}

export async function searchChats(client: ArgosClient, query: string): Promise<Array<SearchResult>> {
  const { hits } = await client.route<{ hits: Array<SearchHit> }>("sessions.searchHistory", {
    query: query.trim(),
    options: { limit: SEARCH_LIMIT },
  });
  return groupHits(hits);
}
