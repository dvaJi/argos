import { describe, expect, test } from "bun:test";
import { mergeFirstPage } from "./conversations";
import type { Conversation } from "./conversations";

const chat = (id: string, updatedAt: number): Conversation => ({
  id,
  title: id,
  agentId: "argos",
  projectDir: null,
  status: "idle",
  updatedAt,
});
const ids = (list: Array<Conversation>) => list.map((item) => item.id);

describe("refreshing the first page", () => {
  test("keeps older pages and moves an updated chat to the top", () => {
    const current = [chat("a", 90), chat("b", 80), chat("c", 50), chat("d", 40)];
    const page = [chat("d", 100), chat("a", 90)];
    const result = mergeFirstPage(current, page, { updatedAt: 85, id: "x" }, { updatedAt: 40, id: "d" });
    expect(ids(result.conversations)).toEqual(["d", "a", "b", "c"]);
    expect(result.cursor).toEqual({ updatedAt: 40, id: "d" });
  });

  test("first load and single-page lists replace", () => {
    expect(mergeFirstPage([], [chat("a", 1)], { updatedAt: 1, id: "a" }, null)).toEqual({
      conversations: [chat("a", 1)],
      cursor: { updatedAt: 1, id: "a" },
    });
    expect(mergeFirstPage([chat("old", 1)], [chat("a", 5)], null, null).conversations).toEqual([chat("a", 5)]);
  });

  test("a fully loaded list stays fully loaded", () => {
    const result = mergeFirstPage([chat("a", 90), chat("c", 50)], [chat("n", 99)], { updatedAt: 80, id: "x" }, null);
    expect(ids(result.conversations)).toEqual(["n", "c"]);
    expect(result.cursor).toBeNull();
  });
});
