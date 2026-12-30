import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArgosError } from "./argos";
import type { ArgosClient } from "./argos";
import { reloadPages } from "./conversations";
import type { Conversation, Cursor, ListPage } from "./conversations";
import { isWithinProject } from "./projects";

export type { Conversation } from "./conversations";

type ListItem = Omit<Conversation, "pinned"> & {
  isPinned?: boolean;
  isDraft?: boolean;
  sessionKind?: string;
  archivedAt?: number | null;
};
type Page = ListPage<ListItem>;

const PAGE_SIZE = 30;
const REFRESH_DEBOUNCE_MS = 400;

/** Threads a person started (no drafts, subagent sessions or archived threads), optionally only in `folders`. */
function visible(items: Array<ListItem>, folders: Array<string> | null): Array<Conversation> {
  return items.flatMap((item) =>
    !item.isDraft &&
    item.sessionKind !== "subagent" &&
    !item.archivedAt &&
    (!folders || folders.some((folder) => item.projectDir !== null && isWithinProject(item.projectDir, folder)))
      ? [
          {
            id: item.id,
            title: item.title,
            agentId: item.agentId,
            projectDir: item.projectDir,
            status: item.status,
            updatedAt: item.updatedAt,
            pinned: item.isPinned === true,
          },
        ]
      : [],
  );
}

async function fetchPage(client: ArgosClient, cursor: Cursor | null): Promise<Page> {
  return client.route<Page>("sessions.listLightweight", { limit: PAGE_SIZE, cursor, includeSubagents: false });
}

/** Chats on the server, newest first; only those in `projectFolders` when given (filtered on the phone). */
export function useConversations(client: ArgosClient, projectFolders: Array<string> | null = null) {
  // Callers build the array while rendering: compare it by its contents.
  const foldersKey = projectFolders && JSON.stringify(projectFolders);
  const folders = useMemo(() => (foldersKey ? (JSON.parse(foldersKey) as Array<string>) : null), [foldersKey]);
  const [conversations, setConversations] = useState<Array<Conversation>>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const cursorRef = useRef<Cursor | null>(null);
  // Pages loaded so far, so a refresh reloads all of them.
  const pagesRef = useRef(1);
  // Mirrors `conversations` so a refresh can merge into what is loaded.
  const conversationsRef = useRef<Array<Conversation>>([]);
  const status = useSyncExternalStore(client.subscribeStatus, client.getStatus);

  /** Reloads the pages loaded so far, replacing what is shown. */
  const refresh = useCallback(async () => {
    try {
      const reloaded = await reloadPages((cursor) => fetchPage(client, cursor), pagesRef.current);
      const known = new Set<string>();
      const next = visible(reloaded.items, folders).filter((item) => !known.has(item.id) && known.add(item.id));
      cursorRef.current = reloaded.cursor;
      pagesRef.current = reloaded.pages;
      conversationsRef.current = next;
      setConversations(next);
      setHasMore(reloaded.cursor !== null);
      setError(null);
    } catch (error_) {
      if (error_ instanceof ArgosError && error_.code !== "endpoint_unreachable") {
        setError(error_.message);
      }
    }
    setLoaded(true);
  }, [client, folders]);

  const loadMore = useCallback(async () => {
    if (!cursorRef.current) {
      return;
    }
    try {
      const page = await fetchPage(client, cursorRef.current);
      cursorRef.current = page.hasMore ? page.nextCursor : null;
      pagesRef.current += 1;
      setHasMore(page.hasMore);
      const known = new Set(conversationsRef.current.map((item) => item.id));
      conversationsRef.current = [
        ...conversationsRef.current,
        ...visible(page.items, folders).filter((item) => !known.has(item.id)),
      ];
      setConversations(conversationsRef.current);
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Couldn't load more chats.");
    }
  }, [client, folders]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = (delay = REFRESH_DEBOUNCE_MS) => {
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => void refresh(), delay);
    };
    const offEvents = client.onEvent((name) => {
      // A status change (working, needs you, finished) changes the row, too.
      if (name === "sessions.updated" || name === "sessions.status.changed") {
        scheduleRefresh();
      }
    });
    const offStatus = client.onStatus((next) => {
      if (next === "online") {
        scheduleRefresh();
      }
    });
    // Bursts of events (several per turn) collapse into one reload.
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
