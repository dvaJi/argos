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

/**
 * Applies a reloaded first page without dropping older pages already loaded: the page replaces
 * everything at least as new as its last raw row (`pageEnd`), older loaded chats stay. With no
 * `pageEnd` the page is the whole list. Returns the cursor to keep paging from.
 */
export function mergeFirstPage(
  current: Array<Conversation>,
  page: Array<Conversation>,
  pageEnd: Cursor | null,
  loadedEnd: Cursor | null,
): { conversations: Array<Conversation>; cursor: Cursor | null } {
  if (!pageEnd) {
    return { conversations: page, cursor: null };
  }
  const inPage = new Set(page.map((item) => item.id));
  const older = current.filter((item) => !inPage.has(item.id) && item.updatedAt < pageEnd.updatedAt);
  // `loadedEnd` null with older chats shown means every page was loaded already.
  const loadedFurther = loadedEnd ? loadedEnd.updatedAt < pageEnd.updatedAt : older.length > 0;
  if (!loadedFurther) {
    return { conversations: page, cursor: pageEnd };
  }
  return { conversations: [...page, ...older], cursor: loadedEnd };
}
