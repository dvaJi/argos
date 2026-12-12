/**
 * Mobile copy of the stream-delta client (docs/issues/stream-deltas). The app
 * does not depend on the shared packages, so this mirrors `applyStreamDelta`
 * (packages/shared-contracts/src/streamDeltas.ts) and the client SDK's
 * reassembler. Keep the three in step.
 */

type Block = Record<string, unknown>;

export type StreamDeltaOp =
  | { op: "reset"; blocks: Array<Block> }
  | { op: "set"; index: number; block: Block }
  | { op: "append"; index: number; path: Array<string>; text: string }
  | { op: "truncate"; length: number };

export interface StreamDelta {
  requestId: string;
  sessionId: string;
  messageId: string;
  updatedAt: number;
  seq: number;
  ops: Array<StreamDeltaOp>;
}

export interface StreamSnapshot {
  kind: "snapshot";
  requestId: string;
  sessionId: string;
  messageId: string;
  updatedAt: number;
  blocks: Array<Block>;
}

export const STREAM_UPDATED = "chat.stream.updated";
export const STREAM_DELTA = "chat.stream.delta";

/** Adds the delta opt-in to a subscription that wants stream snapshots. */
export function withDeltaOptIn(events: Array<string>): Array<string> {
  return events.includes(STREAM_UPDATED) && !events.includes(STREAM_DELTA) ? [...events, STREAM_DELTA] : events;
}

export function applyStreamDelta(blocks: ReadonlyArray<Block>, ops: ReadonlyArray<StreamDeltaOp>): Array<Block> {
  let result = blocks.slice();
  for (const op of ops) {
    if (op.op === "reset") {
      result = op.blocks.map((block) => ({ ...block }));
    } else if (op.op === "truncate") {
      result = result.slice(0, op.length);
    } else if (op.op === "set") {
      if (op.index > result.length) {
        throw new Error(`Stream delta gap: set at ${op.index} on ${result.length} blocks`);
      }
      result[op.index] = { ...op.block };
    } else {
      const current = result[op.index];
      if (!current) {
        throw new Error(`Stream delta gap: append at ${op.index} on ${result.length} blocks`);
      }
      const [first, second] = op.path as [string, string | undefined];
      if (second === undefined) {
        result[op.index] = { ...current, [first]: `${(current[first] as string | undefined) ?? ""}${op.text}` };
      } else {
        const inner = (current[first] as Block | undefined) ?? {};
        result[op.index] = {
          ...current,
          [first]: { ...inner, [second]: `${(inner[second] as string | undefined) ?? ""}${op.text}` },
        };
      }
    }
  }
  return result;
}

/** Finished message ids remembered to ignore their stragglers. */
const MAX_ENDED = 200;

export class StreamDeltaReassembler {
  private readonly streams = new Map<string, { seq: number; blocks: Array<Block> }>();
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

  end(messageId: string): void {
    this.streams.delete(messageId);
    // A resume still in flight must not re-emit the finished message as streaming.
    this.resuming.delete(messageId);
    this.ended.add(messageId);
    if (this.ended.size > MAX_ENDED) {
      this.ended.delete(this.ended.values().next().value as string);
    }
  }

  clear(): void {
    this.streams.clear();
    // Resumes started on the old connection are abandoned (see `startResume`).
    this.resuming.clear();
  }

  private tryApply(delta: StreamDelta): boolean {
    const state = this.streams.get(delta.messageId);
    const isReset = delta.ops[0]?.op === "reset";
    if (state && delta.seq <= state.seq) {
      return true;
    }
    if (!isReset && (!state || delta.seq !== state.seq + 1)) {
      return false;
    }
    let blocks: Array<Block>;
    try {
      blocks = applyStreamDelta(state?.blocks ?? [], delta.ops);
    } catch {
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
      .catch((error: unknown) => console.warn(`[stream-deltas] resume failed for ${messageId}:`, error))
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
