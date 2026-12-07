import { describe, expect, test } from "bun:test";
import { MAX_RELOAD_PAGES, reloadPages } from "./conversations";
import type { Cursor, ListPage } from "./conversations";

/** A server list of `total` rows paged `size` at a time, recording the cursors asked for. */
function server(total: number, size: number) {
  const rows = Array.from({ length: total }, (_, index) => ({ id: `c${index}`, updatedAt: total - index }));
  const asked: Array<Cursor | null> = [];
  const fetchPage = (cursor: Cursor | null): Promise<ListPage<{ id: string }>> => {
    asked.push(cursor);
    const start = cursor ? rows.findIndex((row) => row.id === cursor.id) + 1 : 0;
    const items = rows.slice(start, start + size);
    const last = items.at(-1);
    const hasMore = start + size < rows.length;
    return Promise.resolve({ items, hasMore, nextCursor: last ? { id: last.id, updatedAt: last.updatedAt } : null });
  };
  return { rows, asked, fetchPage };
}

describe("reloading the chat list", () => {
  test("reloads every page that was loaded", async () => {
    const list = server(7, 3);
    const result = await reloadPages(list.fetchPage, 2);
    expect(result.items.map((item) => item.id)).toEqual(["c0", "c1", "c2", "c3", "c4", "c5"]);
    expect(result.pages).toBe(2);
    expect(result.cursor).toEqual({ id: "c5", updatedAt: 2 });
  });

  test("a chat deleted elsewhere drops out of older pages", async () => {
    const list = server(7, 3);
    list.rows.splice(4, 1);
    const result = await reloadPages(list.fetchPage, 2);
    expect(result.items.map((item) => item.id)).not.toContain("c4");
  });

  test("stops when the list ends and reports no cursor", async () => {
    const list = server(4, 3);
    const result = await reloadPages(list.fetchPage, 5);
    expect(result.items).toHaveLength(4);
    expect(result.pages).toBe(2);
    expect(result.cursor).toBeNull();
  });

  test("loads at least one page and at most the cap", async () => {
    expect((await reloadPages(server(5, 3).fetchPage, 0)).pages).toBe(1);
    expect((await reloadPages(server(100, 1).fetchPage, 50)).pages).toBe(MAX_RELOAD_PAGES);
  });
});
