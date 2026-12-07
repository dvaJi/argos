// Chat list data, kept free of native imports so it runs under `bun test`.

export type Conversation = {
  id: string;
  title: string;
  agentId: string;
  projectDir: string | null;
  status: "idle" | "generating" | "blocked" | "done" | "error";
  updatedAt: number;
  /** Pinned chats stay at the top of the list. */
  pinned: boolean;
};

/** Pinned chats first, each group keeping its order (newest first). */
export function pinnedFirst(chats: Array<Conversation>): Array<Conversation> {
  return [...chats.filter((chat) => chat.pinned), ...chats.filter((chat) => !chat.pinned)];
}

/** Paging cursor of `sessions.listLightweight`. */
export type Cursor = { updatedAt: number; id: string };

export type ListPage<T> = { items: Array<T>; nextCursor: Cursor | null; hasMore: boolean };

/** Pages reloaded at most by one refresh; scrolling further loads the rest again. */
export const MAX_RELOAD_PAGES = 10;

/**
 * Reloads as many pages as are loaded (at least one, at most `MAX_RELOAD_PAGES`) instead of
 * merging a fresh first page into the old list: a chat deleted or archived elsewhere then drops
 * out of the older pages too. `cursor` is where to keep paging, null when the list ended.
 */
export async function reloadPages<T>(
  fetchPage: (cursor: Cursor | null) => Promise<ListPage<T>>,
  pageCount: number,
): Promise<{ items: Array<T>; cursor: Cursor | null; pages: number }> {
  const wanted = Math.min(Math.max(pageCount, 1), MAX_RELOAD_PAGES);
  const items: Array<T> = [];
  let cursor: Cursor | null = null;
  let pages = 0;
  do {
    // Each page starts where the previous one ended, so they load one after another.
    // oxlint-disable-next-line no-await-in-loop
    const page: ListPage<T> = await fetchPage(cursor);
    items.push(...page.items);
    cursor = page.hasMore ? page.nextCursor : null;
    pages += 1;
  } while (cursor && pages < wanted);
  return { items, cursor, pages };
}
