import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { sessionsPendingInputsChangedEvent } from "@argos/shared-contracts";
import type { IEventPublisher } from "@argos/backend-core";
import { BunSessionRepository } from "../src/host/bun-session-repository";

/**
 * Pending-input sync events (docs/issues/pending-input-sync): a successful
 * claim-deliver-delete publishes a correction after the row is gone, not only
 * at claim time.
 */
describe("pending input sync events", () => {
  it("emits pendingInputs.changed after delivery deletes the claimed row", async () => {
    const db = new Database(":memory:");
    const events: Array<{ rowState: string | null }> = [];
    const publisher: IEventPublisher = {
      publish(eventName, payload) {
        if (eventName !== sessionsPendingInputsChangedEvent.name) {
          return;
        }
        expect((payload as { sessionId?: unknown }).sessionId).toBe("s1");
        const row = db.prepare("SELECT state FROM daemon_pending_inputs WHERE id = ?").get("item-1") as {
          state: string;
        } | null;
        events.push({ rowState: row?.state ?? null });
      },
      subscribe() {
        return () => {};
      },
    };
    const repo = new BunSessionRepository(
      unsafeCoerce<ConstructorParameters<typeof BunSessionRepository>[0]>(db),
      publisher,
    );
    db.run(
      `INSERT INTO daemon_sessions (id, agent_id, title, status, generation_status, created_at, updated_at)
       VALUES ('s1', 'argos', 'Test', 'idle', 'idle', 1, 1)`,
    );
    db.run(
      `INSERT INTO daemon_pending_inputs (id, session_id, mode, state, payload_json, queue_order, claimed_at, consumed_at, created_at, updated_at)
       VALUES ('item-1', 's1', 'queue', 'pending', '{"text":"next","files":[]}', 0, NULL, NULL, 1, 1)`,
    );

    await repo.consumePendingInput("s1", "item-1", async () => {});
    // emitPendingInputsUpdated lists asynchronously before publishing.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events).toEqual([{ rowState: "claimed" }, { rowState: null }]);
  });
});
