import type { IEventPublisher } from "@argos/backend-core";
import type { ServerWebSocket } from "bun";
import type { StreamDeltaPayload, StreamSnapshotPayload } from "./streamDeltaTracker";
import { StreamDeltaTracker } from "./streamDeltaTracker";

const STREAM_UPDATED = "chat.stream.updated";
/** Subscribing to this event opts a socket into deltas instead of stream snapshots. */
const STREAM_DELTA = "chat.stream.delta";

type WsData = {
  subscriptions: Set<string>;
  authContext?: { sessionId?: string };
};

export class BunEventPublisher implements IEventPublisher {
  private handlers = new Map<string, Set<(payload: unknown) => void>>();
  private clients = new Set<ServerWebSocket<WsData>>();
  private readonly streamDeltas = new StreamDeltaTracker();

  addClient(ws: ServerWebSocket<WsData>): void {
    this.clients.add(ws);
  }

  removeClient(ws: ServerWebSocket<WsData>): void {
    this.clients.delete(ws);
  }

  revokeSession(sessionId: string): void {
    for (const ws of this.clients) {
      if (ws.data.authContext?.sessionId === sessionId) {
        ws.close(4001, "Session revoked");
        this.clients.delete(ws);
      }
    }
  }

  /** Missed deltas for `chat.stream.resume` (docs/issues/stream-deltas). */
  resumeStream(messageId: string, afterSeq: number): Array<StreamDeltaPayload> {
    return this.streamDeltas.resume(messageId, afterSeq);
  }

  publish(eventName: string, payload: unknown): void {
    if (eventName === STREAM_UPDATED) {
      this.publishStreamUpdate(payload as StreamSnapshotPayload);
    } else {
      let envelope: string | null = null;
      for (const ws of this.clients) {
        const subs = ws.data.subscriptions;
        if (subs.has(eventName) || subs.has("*")) {
          envelope ??= JSON.stringify({ type: "event", name: eventName, payload });
          ws.send(envelope);
        }
      }
      if (eventName === "chat.stream.completed" || eventName === "chat.stream.failed") {
        const messageId = (payload as { messageId?: unknown } | null)?.messageId;
        if (typeof messageId === "string") {
          this.streamDeltas.end(messageId);
        }
      }
    }

    const handlers = this.handlers.get(eventName);
    if (handlers) {
      for (const handler of handlers) {
        handler(payload);
      }
    }

    const wildcardHandlers = this.handlers.get("*");
    if (wildcardHandlers) {
      for (const handler of wildcardHandlers) {
        handler(payload);
      }
    }
  }

  /**
   * Delta sockets get numbered changes; the rest keep full snapshots. Each
   * envelope is built once, and only if some socket needs it.
   */
  private publishStreamUpdate(snapshot: StreamSnapshotPayload): void {
    const deltaSockets: Array<ServerWebSocket<WsData>> = [];
    const snapshotSockets: Array<ServerWebSocket<WsData>> = [];
    for (const ws of this.clients) {
      const subs = ws.data.subscriptions;
      if (subs.has(STREAM_DELTA)) {
        deltaSockets.push(ws);
      } else if (subs.has(STREAM_UPDATED) || subs.has("*")) {
        snapshotSockets.push(ws);
      }
    }
    const delta = this.streamDeltas.update(snapshot, deltaSockets.length > 0);
    if (delta) {
      const envelope = JSON.stringify({ type: "event", name: STREAM_DELTA, payload: delta });
      for (const ws of deltaSockets) {
        ws.send(envelope);
      }
    }
    if (snapshotSockets.length > 0) {
      const envelope = JSON.stringify({ type: "event", name: STREAM_UPDATED, payload: snapshot });
      for (const ws of snapshotSockets) {
        ws.send(envelope);
      }
    }
  }

  subscribe(eventName: string, handler: (payload: unknown) => void): () => void {
    if (!this.handlers.has(eventName)) {
      this.handlers.set(eventName, new Set());
    }
    this.handlers.get(eventName)!.add(handler);
    return () => {
      this.handlers.get(eventName)?.delete(handler);
    };
  }
}
