/**
 * `argos_session_wait`: block an orchestrator tool call until a delegated
 * session's work is finished, needs the user, fails, or the wait runs out.
 * See docs/issues/orchestrator-tools.
 */

import { isRunningSessionStatus } from "@argos/shared-contracts";

export type SessionWaitOutcome = "done" | "error" | "needs_user_action" | "timeout" | "aborted" | "not_found";

export interface SessionWaitResult {
  outcome: SessionWaitOutcome;
  generationStatus: string | null;
  /** Inputs still queued for the session (a failed turn leaves them for the user). */
  pendingInputs: number;
  lastAssistantText: string | null;
  waitedMs: number;
}

export interface SessionWaitDeps {
  /** Subscribe to daemon events; returns an unsubscribe function. */
  subscribe(eventName: string, handler: (payload: unknown) => void): () => void;
  /** True while a turn is reserved or running (TurnCoordinator). */
  isBusy(sessionId: string): boolean;
  getGenerationStatus(sessionId: string): string | null | undefined;
  pendingInputCount(sessionId: string): number;
  /** The latest assistant message: its text and whether a prompt awaits the user. */
  lastAssistant(sessionId: string): { text: string | null; needsUserAction: boolean } | null;
  now?(): number;
}

export interface SessionWaitOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Keeps waiting through prompts and reports when one starts or ends, instead of finishing on it. */
  onNeedsUser?(needsUser: boolean): void;
}

/** Waits for a session's work to end; `outcome` only. */
export type WaitForTurn = (
  sessionId: string,
  options: Pick<SessionWaitOptions, "signal" | "onNeedsUser">,
) => Promise<SessionWaitOutcome>;

const SESSION_WAIT_DEFAULT_MS = 10 * 60 * 1000;
const SESSION_WAIT_MAX_MS = 30 * 60 * 1000;
/** Re-check cadence; events normally resolve the wait first. */
const POLL_MS = 2000;
const WATCHED_EVENTS = [
  "sessions.status.changed",
  "chat.stream.updated",
  "chat.stream.completed",
  "chat.stream.failed",
];

function clampWaitMs(timeoutMs: unknown): number {
  const value = Number(timeoutMs);
  if (!Number.isFinite(value) || value <= 0) {
    return SESSION_WAIT_DEFAULT_MS;
  }
  return Math.min(Math.max(value, 1000), SESSION_WAIT_MAX_MS);
}

export function waitForSession(
  deps: SessionWaitDeps,
  sessionId: string,
  options: SessionWaitOptions = {},
): Promise<SessionWaitResult> {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const timeoutMs = clampWaitMs(options.timeoutMs);

  return new Promise<SessionWaitResult>((resolve) => {
    const cleanups: Array<() => void> = [];
    let settled = false;
    // A finished turn with queued inputs drains on the next tick; the first
    // idle sighting with a queue waits one more check before calling it done.
    let idleWithQueueSeen = false;
    let reportedNeedsUser: boolean | null = null;

    const finish = (outcome: SessionWaitOutcome) => {
      if (settled) {
        return;
      }
      settled = true;
      for (const cleanup of cleanups) {
        cleanup();
      }
      const last = deps.lastAssistant(sessionId);
      resolve({
        outcome,
        generationStatus: deps.getGenerationStatus(sessionId) ?? null,
        pendingInputs: deps.pendingInputCount(sessionId),
        lastAssistantText: last?.text ?? null,
        waitedMs: now() - startedAt,
      });
    };

    const evaluate = (fromPoll: boolean) => {
      if (settled) {
        return;
      }
      const status = deps.getGenerationStatus(sessionId);
      if (status === null || status === undefined) {
        finish("not_found");
        return;
      }
      const needsUser = deps.lastAssistant(sessionId)?.needsUserAction ?? false;
      if (needsUser && !options.onNeedsUser) {
        finish("needs_user_action");
        return;
      }
      if (needsUser !== reportedNeedsUser) {
        reportedNeedsUser = needsUser;
        options.onNeedsUser?.(needsUser);
      }
      if (deps.isBusy(sessionId) || isRunningSessionStatus(status)) {
        idleWithQueueSeen = false;
        return;
      }
      if (status === "error") {
        finish("error");
        return;
      }
      if (deps.pendingInputCount(sessionId) > 0 && !(fromPoll && idleWithQueueSeen)) {
        idleWithQueueSeen = true;
        return;
      }
      finish("done");
    };

    // Subscribe before the first read, so a turn that ends in between is seen.
    for (const eventName of WATCHED_EVENTS) {
      cleanups.push(
        deps.subscribe(eventName, (payload) => {
          if ((payload as { sessionId?: unknown } | null)?.sessionId === sessionId) {
            // The settle publishes its status before it drops the turn's busy
            // reservation (after an await); a macrotask lets that finish first,
            // otherwise the wait would sit until the next poll.
            setTimeout(() => evaluate(false), 0);
          }
        }),
      );
    }
    const poll = setInterval(() => evaluate(true), POLL_MS);
    cleanups.push(() => clearInterval(poll));
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    cleanups.push(() => clearTimeout(timer));
    if (options.signal) {
      if (options.signal.aborted) {
        finish("aborted");
        return;
      }
      const onAbort = () => finish("aborted");
      options.signal.addEventListener("abort", onAbort, { once: true });
      cleanups.push(() => options.signal?.removeEventListener("abort", onAbort));
    }
    evaluate(false);
  });
}

/** The session state `waitForSession` reads, from the daemon's tables. */
export function createSessionWaitDeps(deps: {
  db: { prepare(sql: string): { get(...params: Array<unknown>): unknown } };
  subscribe: SessionWaitDeps["subscribe"];
  isBusy: SessionWaitDeps["isBusy"];
}): SessionWaitDeps {
  return {
    subscribe: deps.subscribe,
    isBusy: deps.isBusy,
    getGenerationStatus: (id) =>
      (
        deps.db.prepare("SELECT generation_status AS status FROM daemon_sessions WHERE id = ?").get(id) as
          | { status: string }
          | undefined
      )?.status ?? null,
    pendingInputCount: (id) =>
      (
        deps.db
          .prepare("SELECT COUNT(*) AS count FROM daemon_pending_inputs WHERE session_id = ? AND state != 'claimed'")
          .get(id) as { count: number } | undefined
      )?.count ?? 0,
    lastAssistant: (id) => {
      const row = deps.db
        .prepare(
          "SELECT content FROM daemon_messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at DESC, rowid DESC LIMIT 1",
        )
        .get(id) as { content: string } | undefined;
      return row ? summarizeAssistantBlocks(row.content) : null;
    },
  };
}

/** Text and pending-prompt state of an assistant message's blocks. */
export function summarizeAssistantBlocks(content: string): { text: string | null; needsUserAction: boolean } {
  let blocks: unknown;
  try {
    blocks = JSON.parse(content);
  } catch {
    return { text: content || null, needsUserAction: false };
  }
  if (!Array.isArray(blocks)) {
    return { text: null, needsUserAction: false };
  }
  const parts: Array<string> = [];
  let needsUserAction = false;
  for (const block of blocks as Array<Record<string, unknown>>) {
    if (block?.type === "content" && typeof block.content === "string") {
      parts.push(block.content);
    }
    const extra = block?.extra as Record<string, unknown> | undefined;
    if (extra?.needsUserAction === true && block?.status === "pending") {
      needsUserAction = true;
    }
  }
  const text = parts.join("").trim();
  return { text: text || null, needsUserAction };
}
