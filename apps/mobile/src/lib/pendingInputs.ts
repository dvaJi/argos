// Messages queued while the agent works. The server runs them in order once the turn ends;
// "send now" steers one into the running turn instead.
import type { ArgosClient } from "./argos";
import { routeCommand } from "./commands";

export type PendingInput = {
  id: string;
  mode: "queue" | "steer";
  state: "pending" | "claimed" | "consumed";
  payload: { text: string };
  queueOrder: number | null;
  createdAt: number;
};

export type QueuedMessage = { id: string; text: string };

/**
 * Orders async queue loads against direct event pushes: work started under an
 * older version is discarded once a newer load starts or an event applies.
 */
export function createRequestVersion() {
  let version = 0;
  return {
    begin(): number {
      version += 1;
      return version;
    },
    invalidate(): void {
      version += 1;
    },
    isCurrent(id: number): boolean {
      return id === version;
    },
  };
}

/** Queue items still waiting to run, in run order. */
export function queuedMessages(items: Array<PendingInput>): Array<QueuedMessage> {
  return items
    .filter((item) => item.mode === "queue" && item.state === "pending")
    .sort((a, b) => (a.queueOrder ?? a.createdAt) - (b.queueOrder ?? b.createdAt))
    .map((item) => ({ id: item.id, text: item.payload.text }));
}

export async function listPendingInputs(client: ArgosClient, sessionId: string): Promise<Array<PendingInput>> {
  const { items } = await client.route<{ items: Array<PendingInput> }>("sessions.listPendingInputs", { sessionId });
  return items;
}

export async function queueMessage(client: ArgosClient, sessionId: string, text: string): Promise<void> {
  // Idempotent: a lost response is retried without queuing the message twice.
  await routeCommand(client, "sessions.queuePendingInput", { sessionId, content: { text: text.trim() } });
}

export async function steerQueued(client: ArgosClient, sessionId: string, itemId: string): Promise<void> {
  await client.route("sessions.steerPendingInput", { sessionId, itemId });
}

export async function removeQueued(client: ArgosClient, sessionId: string, itemId: string): Promise<void> {
  await client.route("sessions.deletePendingInput", { sessionId, itemId });
}
