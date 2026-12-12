import type { StreamDeltaOp, StreamDiffState } from "@argos/shared-contracts";
import { diffStreamBlocks } from "@argos/shared-contracts";

/**
 * Per-message delta state for `chat.stream.delta` (docs/issues/stream-deltas):
 * the diff base, the sequence number and the last deltas for resume.
 */

export interface StreamSnapshotPayload {
  requestId: string;
  sessionId: string;
  messageId: string;
  updatedAt: number;
  blocks: ReadonlyArray<unknown>;
}

export interface StreamDeltaPayload {
  requestId: string;
  sessionId: string;
  messageId: string;
  updatedAt: number;
  seq: number;
  ops: Array<StreamDeltaOp>;
}

interface StreamState {
  seq: number;
  /** Null when snapshots were published with no delta client: the next delta is a reset. */
  diff: StreamDiffState | null;
  latest: StreamSnapshotPayload;
  recent: Array<StreamDeltaPayload>;
  touchedAt: number;
  endTimer?: ReturnType<typeof setTimeout>;
}

/** Deltas kept per message for resume; older gaps get a reset. */
const RESUME_WINDOW = 128;
/** How long a finished stream stays resumable. */
const ENDED_STREAM_TTL_MS = 30_000;
/**
 * Streams that never end (a snapshot for an already saved message, a provider
 * that skips completed/failed) are dropped after this long without an update,
 * and at most MAX_STREAMS are kept, so the tracker cannot grow without bound.
 */
const IDLE_STREAM_TTL_MS = 10 * 60 * 1000;
const MAX_STREAMS = 64;
const SWEEP_EVERY_MS = 60_000;
/** Seq numbers kept for dropped streams (a number each, so cheap). */
const MAX_DROPPED_SEQS = 4096;

export class StreamDeltaTracker {
  private readonly streams = new Map<string, StreamState>();
  /**
   * Last seq of streams dropped before they ended. If one publishes again it
   * continues from here: clients holding a higher seq would ignore a restart at 1.
   */
  private readonly droppedSeqs = new Map<string, number>();
  private lastSweepAt = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Records a snapshot. With `wantDelta`, returns its delta (a reset when the
   * stream is new or was tracked without diffing); otherwise only remembers
   * the snapshot, skipping the diff work no client needs.
   */
  update(snapshot: StreamSnapshotPayload, wantDelta: boolean): StreamDeltaPayload | null {
    const now = this.now();
    let state = this.streams.get(snapshot.messageId);
    if (!state) {
      this.evictIdle(now);
      const seq = this.droppedSeqs.get(snapshot.messageId) ?? 0;
      this.droppedSeqs.delete(snapshot.messageId);
      state = { seq, diff: null, latest: snapshot, recent: [], touchedAt: now };
      this.streams.set(snapshot.messageId, state);
    } else if (now - this.lastSweepAt >= SWEEP_EVERY_MS) {
      this.evictIdle(now);
    }
    state.latest = snapshot;
    state.touchedAt = now;
    if (!wantDelta) {
      state.diff = null;
      return null;
    }
    const { ops, state: diff } = diffStreamBlocks(state.diff, snapshot.blocks);
    state.diff = diff;
    if (ops.length === 0) {
      return null;
    }
    state.seq += 1;
    const delta: StreamDeltaPayload = {
      requestId: snapshot.requestId,
      sessionId: snapshot.sessionId,
      messageId: snapshot.messageId,
      updatedAt: snapshot.updatedAt,
      seq: state.seq,
      ops,
    };
    state.recent.push(delta);
    if (state.recent.length > RESUME_WINDOW) {
      state.recent.shift();
    }
    return delta;
  }

  /** Deltas after `afterSeq`, or one reset when they are no longer all kept. */
  resume(messageId: string, afterSeq: number): Array<StreamDeltaPayload> {
    const state = this.streams.get(messageId);
    if (!state) {
      return [];
    }
    const first = state.recent[0];
    if (state.diff && afterSeq <= state.seq && first && first.seq <= afterSeq + 1) {
      return state.recent.filter((delta) => delta.seq > afterSeq);
    }
    // A reset of the latest snapshot. It takes a new seq, so a client whose
    // own seq is ahead of what it holds cannot mistake it for an old delta.
    const { ops, state: diff } = diffStreamBlocks(null, state.latest.blocks);
    state.diff = diff;
    state.seq += 1;
    const reset: StreamDeltaPayload = { ...this.header(state.latest), seq: state.seq, ops };
    state.recent = [reset];
    return [reset];
  }

  /** The stream finished; keep it resumable briefly, then forget it. */
  end(messageId: string): void {
    const state = this.streams.get(messageId);
    if (!state || state.endTimer) {
      return;
    }
    state.endTimer = setTimeout(() => this.streams.delete(messageId), ENDED_STREAM_TTL_MS);
    state.endTimer.unref?.();
  }

  get size(): number {
    return this.streams.size;
  }

  /** Drops idle streams, then the least recently updated ones past the cap (room for one more). */
  private evictIdle(now: number): void {
    this.lastSweepAt = now;
    for (const [messageId, state] of this.streams) {
      if (now - state.touchedAt >= IDLE_STREAM_TTL_MS) {
        this.forget(messageId, state);
      }
    }
    if (this.streams.size < MAX_STREAMS) {
      return;
    }
    const oldestFirst = [...this.streams].sort(([, a], [, b]) => a.touchedAt - b.touchedAt);
    for (const [messageId, state] of oldestFirst.slice(0, this.streams.size - MAX_STREAMS + 1)) {
      this.forget(messageId, state);
    }
  }

  private forget(messageId: string, state: StreamState): void {
    if (state.endTimer) {
      clearTimeout(state.endTimer);
    }
    this.streams.delete(messageId);
    this.droppedSeqs.set(messageId, state.seq);
    if (this.droppedSeqs.size > MAX_DROPPED_SEQS) {
      this.droppedSeqs.delete(this.droppedSeqs.keys().next().value as string);
    }
  }

  private header(snapshot: StreamSnapshotPayload) {
    return {
      requestId: snapshot.requestId,
      sessionId: snapshot.sessionId,
      messageId: snapshot.messageId,
      updatedAt: snapshot.updatedAt,
    };
  }
}
