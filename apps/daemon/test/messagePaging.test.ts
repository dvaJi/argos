import { describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { BunSessionRepository } from "../src/host/bun-session-repository";

function createRepository() {
  const db = new Database(":memory:");
  const repo = new BunSessionRepository(unsafeCoerce(db), {
    publish: () => undefined,
    subscribe: () => () => undefined,
  });
  return { db, repo };
}

async function seedSession(repo: BunSessionRepository, db: Database, count: number, sameTimestampPairs = true) {
  const session = await repo.create({ agentId: "argos", message: "" }, -1);
  const insert = db.prepare(
    `INSERT INTO daemon_messages
       (id, session_id, role, content, created_at, updated_at, metadata, status, is_context_edge, trace_count)
     VALUES (?, ?, ?, ?, ?, ?, '{}', 'sent', 0, 0)`,
  );
  for (let index = 0; index < count; index += 1) {
    const createdAt = sameTimestampPairs ? 1_000 + Math.floor(index / 2) : 1_000 + index;
    insert.run(
      `m-${String(index).padStart(4, "0")}`,
      session.id,
      index % 2 === 0 ? "user" : "assistant",
      index % 2 === 0
        ? JSON.stringify({ text: `message ${index}`, files: [] })
        : `[{"type":"content","content":"${index}"}]`,
      createdAt,
      createdAt,
    );
  }
  return session.id;
}

describe("BunSessionRepository.listMessagesPage", () => {
  it("returns the newest window and pages older messages without loading the full transcript", async () => {
    const { db, repo } = createRepository();
    const sessionId = await seedSession(repo, db, 237);
    const all = await repo.listMessages(sessionId);
    expect(all).toHaveLength(237);

    const first = await repo.listMessagesPage(sessionId, { limit: 100 });
    expect(first.messages).toEqual(all.slice(-100));
    expect(first.messages[0]?.orderSeq).toBe(138);
    expect(first.messages.at(-1)?.orderSeq).toBe(237);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toEqual({ orderSeq: 138, id: all[137]?.id });

    const collected = [...first.messages];
    let cursor = first.nextCursor;
    let pages = 1;
    while (cursor) {
      const page = await repo.listMessagesPage(sessionId, { limit: 50, cursor });
      expect(page.messages.length).toBeLessThanOrEqual(50);
      collected.unshift(...page.messages);
      cursor = page.nextCursor;
      pages += 1;
    }
    expect(pages).toBe(4);
    expect(collected).toEqual(all);
  });

  it("handles timestamp ties by rowid across page boundaries", async () => {
    const { db, repo } = createRepository();
    const sessionId = await seedSession(repo, db, 30, true);
    const all = await repo.listMessages(sessionId);

    const first = await repo.listMessagesPage(sessionId, { limit: 7 });
    expect(first.messages).toEqual(all.slice(-7));
    const rest = await repo.listMessagesPage(sessionId, { limit: 100, cursor: first.nextCursor });
    expect(rest.messages).toEqual(all.slice(0, -7));
    expect(rest.hasMore).toBe(false);
    expect(rest.nextCursor).toBeNull();
  });

  it("falls back to positional paging when the cursor row was deleted", async () => {
    const { db, repo } = createRepository();
    const sessionId = await seedSession(repo, db, 40, false);
    const before = await repo.listMessages(sessionId);
    const first = await repo.listMessagesPage(sessionId, { limit: 10 });
    const cursor = first.nextCursor!;
    db.prepare("DELETE FROM daemon_messages WHERE id = ?").run(cursor.id);

    const page = await repo.listMessagesPage(sessionId, { limit: 10, cursor });
    expect(page.messages).toEqual(before.slice(20, 30));
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toEqual({ orderSeq: 21, id: before[20]?.id });
  });
});
