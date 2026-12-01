import { afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TurnSnapshotService } from "../src/host/turnSnapshotService";

const tempDirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("TurnSnapshotService", () => {
  it("restores modified, added, and deleted files, and redoes the turn", async () => {
    const workspace = await tempDir("argos-undo-workspace-");
    const dataDir = await tempDir("argos-undo-data-");
    await writeFile(path.join(workspace, "a.txt"), "one");
    await writeFile(path.join(workspace, "b.txt"), "keep");
    await writeFile(path.join(workspace, "untouched.txt"), "old");
    const db = new Database(":memory:");
    const service = new TurnSnapshotService({ db, dataDir });

    await service.beginTurn({ sessionId: "session-1", userMessageId: "user-1", workspace, userText: "change a" });
    await writeFile(path.join(workspace, "a.txt"), "two");
    await writeFile(path.join(workspace, "c.txt"), "added");
    await rm(path.join(workspace, "b.txt"));
    await service.endTurn({ sessionId: "session-1", userMessageId: "user-1" });
    await writeFile(path.join(workspace, "untouched.txt"), "user change");

    expect(service.state("session-1").available).toBe(true);

    const undo = await service.undo("session-1");
    expect(await readFile(path.join(workspace, "a.txt"), "utf8")).toBe("one");
    expect(await readFile(path.join(workspace, "b.txt"), "utf8")).toBe("keep");
    await expect(readFile(path.join(workspace, "c.txt"), "utf8")).rejects.toThrow();
    expect(await readFile(path.join(workspace, "untouched.txt"), "utf8")).toBe("user change");
    expect(undo.restored).toContain("a.txt");
    expect(undo.deleted).toContain("c.txt");

    service.recordUndo("session-1", "user-1", [{ id: "message-1" }]);
    expect(service.state("session-1").canRedo).toBe(true);
    await service.redo("session-1", "user-1");
    expect(await readFile(path.join(workspace, "a.txt"), "utf8")).toBe("two");
    expect(await readFile(path.join(workspace, "c.txt"), "utf8")).toBe("added");
    await expect(readFile(path.join(workspace, "b.txt"), "utf8")).rejects.toThrow();
  });

  it("skips large files", async () => {
    const workspace = await tempDir("argos-undo-large-");
    const dataDir = await tempDir("argos-undo-large-data-");
    await writeFile(path.join(workspace, "small.txt"), "ok");
    await writeFile(path.join(workspace, "big.bin"), Buffer.alloc(2 * 1024 * 1024 + 1));
    const db = new Database(":memory:");
    const service = new TurnSnapshotService({ db, dataDir });
    await service.beginTurn({ sessionId: "s", userMessageId: "u", workspace, userText: "x" });
    await service.endTurn({ sessionId: "s", userMessageId: "u" });
    const undo = await service.undo("s");
    expect(undo.skipped.length).toBe(0);
    expect(service.state("s").note).toContain("Skipped");
  });

  it("prunes snapshots, redo records and directories beyond the keep window", async () => {
    const workspace = await tempDir("argos-undo-prune-workspace-");
    const dataDir = await tempDir("argos-undo-prune-data-");
    await writeFile(path.join(workspace, "a.txt"), "one");
    const db = new Database(":memory:");
    const service = new TurnSnapshotService({ db, dataDir });

    for (let turn = 1; turn <= 7; turn++) {
      const userMessageId = `user-${turn}`;
      await service.beginTurn({ sessionId: "s", userMessageId, workspace, userText: `turn ${turn}` });
      await writeFile(path.join(workspace, "a.txt"), `content ${turn}`);
      await service.endTurn({ sessionId: "s", userMessageId });
      if (turn === 2) service.recordUndo("s", userMessageId, [{ id: "message-2" }]);
    }

    const kept = db.prepare("SELECT user_message_id FROM argos_turn_snapshots ORDER BY created_at").all() as Array<{
      user_message_id: string;
    }>;
    expect(kept.map((row) => row.user_message_id)).toEqual(["user-3", "user-4", "user-5", "user-6", "user-7"]);
    // The removed turns' directories are gone; the kept ones remain.
    await expect(stat(path.join(dataDir, "undo", "s", "user-1"))).rejects.toThrow();
    await expect(stat(path.join(dataDir, "undo", "s", "user-2"))).rejects.toThrow();
    await expect(stat(path.join(dataDir, "undo", "s", "user-5", "start"))).resolves.toBeDefined();

    // The redo record of a pruned turn went with it; kept turns survive.
    expect(service.getUndoMessages("s", "user-2")).toBeNull();
    service.recordUndo("s", "user-6", [{ id: "message-6" }]);
    expect(service.getUndoMessages("s", "user-6")).not.toBeNull();

    // The latest state is untouched by pruning.
    expect(service.state("s").available).toBe(true);
    expect(service.state("s").userMessageId).toBe("user-7");
  });

  it("reports the newest turn even when two turns begin in the same millisecond", async () => {
    const dataDir = await tempDir("argos-undo-tie-data-");
    const db = new Database(":memory:");
    const service = new TurnSnapshotService({ db, dataDir });
    // `created_at` is Date.now(): a fast runner can start two turns within one
    // millisecond, and the newest turn must still win on insert order.
    const insert = db.prepare(
      `INSERT INTO argos_turn_snapshots
       (session_id, user_message_id, workspace, start_dir, end_dir, user_text, start_manifest, end_manifest, restorable, note, created_at, updated_at)
       VALUES ('s', ?, 'ws', 'start', NULL, 't', '[]', NULL, 1, NULL, 1700000000000, 1700000000000)`,
    );
    insert.run("user-6");
    insert.run("user-7");

    expect(service.state("s").userMessageId).toBe("user-7");
  });
});
