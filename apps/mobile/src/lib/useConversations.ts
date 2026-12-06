import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArgosError } from "./argos";
import type { ArgosClient } from "./argos";

export type Conversation = {
  id: string;
  title: string;
  agentId: string;
  projectDir: string | null;
  status: "idle" | "generating" | "blocked" | "done" | "error";
  updatedAt: number;
};

type ListItem = Conversation & { isDraft?: boolean; sessionKind?: string; archivedAt?: number | null };
type Cursor = { updatedAt: number; id: string };
type Page = { items: Array<ListItem>; nextCursor: Cursor | null; hasMore: boolean };

const PAGE_SIZE = 30;
const REFRESH_DEBOUNCE_MS = 400;

/** Threads a person started: no drafts, no subagent sessions, no archived threads. */
function visible(items: Array<ListItem>): Array<Conversation> {
  return items.flatMap((item) =>
    !item.isDraft && item.sessionKind !== "subagent" && !item.archivedAt
      ? [
          {
            id: item.id,
            title: item.title,
            agentId: item.agentId,
            projectDir: item.projectDir,
            status: item.status,
            updatedAt: item.updatedAt,
          },
        ]
      : [],
  );
}

async function fetchPage(client: ArgosClient, cursor: Cursor | null): Promise<Page> {
  return client.route<Page>("sessions.listLightweight", { limit: PAGE_SIZE, cursor, includeSubagents: false });
}

export function useConversations(client: ArgosClient) {
  const [conversations, setConversations] = useState<Array<Conversation>>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const cursorRef = useRef<Cursor | null>(null);
  const status = useSyncExternalStore(client.subscribeStatus, client.getStatus);

  /** Reloads the first page, replacing what is shown. */
  const refresh = useCallback(async () => {
    try {
      const page = await fetchPage(client, null);
      cursorRef.current = page.nextCursor;
      setConversations(visible(page.items));
      setHasMore(page.hasMore);
      setError(null);
    } catch (error_) {
      if (error_ instanceof ArgosError && error_.code !== "endpoint_unreachable") {
        setError(error_.message);
      }
    }
    setLoaded(true);
  }, [client]);

  const loadMore = useCallback(async () => {
    if (!cursorRef.current) {
      return;
    }
    try {
      const page = await fetchPage(client, cursorRef.current);
      cursorRef.current = page.nextCursor;
      setHasMore(page.hasMore);
      setConversations((current) => {
        const known = new Set(current.map((item) => item.id));
        return [...current, ...visible(page.items).filter((item) => !known.has(item.id))];
      });
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Couldn't load more chats.");
    }
  }, [client]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = (delay = REFRESH_DEBOUNCE_MS) => {
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => void refresh(), delay);
    };
    const offEvents = client.onEvent((name) => {
      if (name === "sessions.updated") {
        scheduleRefresh();
      }
    });
    const offStatus = client.onStatus((next) => {
      if (next === "online") {
        scheduleRefresh();
      }
    });
    // Bursts of `sessions.updated` (one per streamed turn) collapse into one reload.
    scheduleRefresh(0);
    return () => {
      if (timer) {
        clearTimeout(timer);
      }
      offEvents();
      offStatus();
    };
  }, [client, refresh]);

  return { conversations, loaded, error, hasMore, status, refresh, loadMore };
}
