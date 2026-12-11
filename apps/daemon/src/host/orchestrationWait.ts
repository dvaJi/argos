/**
 * `argos_session_wait`: block an orchestrator tool call until a delegated
 * session's work is finished, needs the user, fails, or the wait runs out.
 * See docs/issues/orchestrator-tools.
 */

type SessionWaitOutcome = "done" | "error" | "needs_user_action" | "timeout" | "aborted" | "not_found";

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
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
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
      if (deps.lastAssistant(sessionId)?.needsUserAction) {
        finish("needs_user_action");
        return;
      }
      if (deps.isBusy(sessionId) || status === "generating") {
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
