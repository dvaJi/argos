import type { StreamDeltaOp } from "@argos/shared-contracts/streamDeltas";
import { applyStreamDelta } from "@argos/shared-contracts/streamDeltas";

/**
 * Rebuilds `chat.stream.updated` snapshots from `chat.stream.delta` events
 * (docs/issues/stream-deltas), so listeners keep receiving full snapshots.
 * A gap (missed or out-of-order seq) asks the daemon for what was missed;
 * live deltas that arrive meanwhile are held and replayed after it.
 */

export interface StreamDelta {
  requestId: string;
  sessionId: string;
  messageId: string;
  updatedAt: number;
  seq: number;
  ops: ReadonlyArray<StreamDeltaOp>;
}

export interface StreamSnapshot {
  kind: "snapshot";
  requestId: string;
  sessionId: string;
  messageId: string;
  updatedAt: number;
  blocks: Array<unknown>;
}

interface StreamState {
  seq: number;
  blocks: Array<unknown>;
}

/** Finished message ids remembered to ignore their stragglers. */
const MAX_ENDED = 200;

export class StreamDeltaReassembler {
  private readonly streams = new Map<string, StreamState>();
  private readonly resuming = new Map<string, Array<StreamDelta>>();
  /** Finished streams: late deltas and resume answers for them are ignored. */
  private readonly ended = new Set<string>();

  constructor(
    private readonly resume: (messageId: string, afterSeq: number) => Promise<ReadonlyArray<StreamDelta>>,
    private readonly emit: (snapshot: StreamSnapshot) => void,
  ) {}

  handle(delta: StreamDelta): void {
    if (this.ended.has(delta.messageId)) {
      return;
    }
    const held = this.resuming.get(delta.messageId);
    if (held) {
      held.push(delta);
      return;
    }
    if (!this.tryApply(delta)) {
      // Held too: it applies once the resume fills the gap before it.
      this.startResume(delta.messageId).push(delta);
    }
  }

  /** The stream finished: drop its state. */
  end(messageId: string): void {
    this.streams.delete(messageId);
    // A resume still in flight must not re-emit the finished message as streaming.
    this.resuming.delete(messageId);
    this.ended.add(messageId);
    if (this.ended.size > MAX_ENDED) {
      this.ended.delete(this.ended.values().next().value as string);
    }
  }

  /** After a reconnect nothing is known to be in order; the next delta resyncs. */
  clear(): void {
    this.streams.clear();
    // Resumes started on the old connection are abandoned (see `startResume`).
    this.resuming.clear();
  }

  /** Applies an in-order delta (or a reset); false when it does not fit. */
  private tryApply(delta: StreamDelta): boolean {
    const state = this.streams.get(delta.messageId);
    const isReset = delta.ops[0]?.op === "reset";
    if (state && delta.seq <= state.seq) {
      return true; // already applied
    }
    if (!isReset && (!state || delta.seq !== state.seq + 1)) {
      return false;
    }
    let blocks: Array<unknown>;
    try {
      blocks = applyStreamDelta(state?.blocks ?? [], delta.ops);
    } catch {
      // Ops that do not fit the blocks we hold: treat it like a gap.
      this.streams.delete(delta.messageId);
      return false;
    }
    this.streams.set(delta.messageId, { seq: delta.seq, blocks });
    this.emit({
      kind: "snapshot",
      requestId: delta.requestId,
      sessionId: delta.sessionId,
      messageId: delta.messageId,
      updatedAt: delta.updatedAt,
      blocks,
    });
    return true;
  }

  /** Starts a resume; returns the list that holds live deltas until it answers. */
  private startResume(messageId: string): Array<StreamDelta> {
    const held: Array<StreamDelta> = [];
    this.resuming.set(messageId, held);
    const afterSeq = this.streams.get(messageId)?.seq ?? 0;
    const current = () => this.resuming.get(messageId) === held;
    void this.resume(messageId, afterSeq)
      .then((missed) => {
        if (!current()) {
          return;
        }
        for (const delta of missed) {
          this.tryApply(delta);
        }
      })
      .catch((error: unknown) => {
        console.warn(`[stream-deltas] resume failed for ${messageId}:`, error);
      })
      .finally(() => {
        if (!current()) {
          return; // the stream ended or the connection reset meanwhile
        }
        this.resuming.delete(messageId);
        if ((this.streams.get(messageId)?.seq ?? 0) === afterSeq && held[0]?.ops[0]?.op !== "reset") {
          // No progress (failed, or the stream is gone): drop what was held
          // instead of retrying at once; the next live delta tries again.
          return;
        }
        for (const [index, delta] of held.entries()) {
          if (!this.tryApply(delta)) {
            // Still a gap; one more resume from where we are, holding the rest.
            this.startResume(messageId).push(...held.slice(index));
            return;
          }
        }
      });
    return held;
  }
}
