import type { SendMessageInput } from "@argos/shared/types/agent-interface";

/**
 * Thrown by a provider port when a session already has a turn running (or
 * starting). Ports throw it before writing any message rows, so a rejected
 * send leaves no orphan user/assistant messages behind.
 */
export class SessionBusyError extends Error {
  readonly code = "SESSION_BUSY";

  constructor(readonly sessionId: string) {
    super(`Session ${sessionId} already has an active turn.`);
    this.name = "SessionBusyError";
  }
}

export function isSessionBusyError(error: unknown): error is SessionBusyError {
  return error instanceof SessionBusyError || (error as { code?: unknown } | null)?.code === "SESSION_BUSY";
}

export type SendOrQueueResult =
  | { mode: "started"; requestId?: string; messageId?: string }
  | { mode: "queued"; pendingInputId: string | null };

interface SendOrQueueDeps {
  providerExecutionPort: {
    sendMessage(sessionId: string, input: SendMessageInput): Promise<unknown>;
    getActiveGeneration?(sessionId: string): unknown;
    /** Sees a turn that is still starting, which `getActiveGeneration` does not. */
    isTurnBusy?(sessionId: string): boolean;
  };
  sessionRepository: {
    queuePendingInput?(sessionId: string, input: SendMessageInput): Promise<unknown>;
    resumePendingQueue?(sessionId: string): Promise<void>;
  };
}

/**
 * Starts a turn when the session is idle, otherwise appends the input to the
 * session's pending queue (drained when the running turn settles). Use this
 * for non-interactive callers (orchestrator tools, schedules, triggers) that
 * must not fail just because the session is busy.
 */
export async function sendOrQueue(
  deps: SendOrQueueDeps,
  sessionId: string,
  input: SendMessageInput,
): Promise<SendOrQueueResult> {
  const repository = deps.sessionRepository;
  const queue = repository.queuePendingInput
    ? async (): Promise<SendOrQueueResult> => {
        const item = await repository.queuePendingInput!(sessionId, input);
        // The turn may have settled (and drained) between the busy check and
        // the insert; kick the drain so the item is not stranded. It no-ops
        // while the session is still generating.
        void repository
          .resumePendingQueue?.(sessionId)
          .catch((error: unknown) =>
            console.warn(`[pending-inputs] Drain kick failed for session ${sessionId}:`, error),
          );
        return { mode: "queued", pendingInputId: pendingId(item) };
      }
    : null;
  const port = deps.providerExecutionPort;
  if (queue && (port.isTurnBusy?.(sessionId) || port.getActiveGeneration?.(sessionId))) {
    return await queue();
  }
  try {
    const started = (await deps.providerExecutionPort.sendMessage(sessionId, input)) as
      | { requestId?: string; messageId?: string }
      | undefined;
    return { mode: "started", requestId: started?.requestId, messageId: started?.messageId };
  } catch (error) {
    // Lost a race with another sender: the port rejected before writing rows.
    if (queue && isSessionBusyError(error)) {
      return await queue();
    }
    throw error;
  }
}

function pendingId(item: unknown): string | null {
  const id = (item as { id?: unknown } | null)?.id;
  return typeof id === "string" ? id : null;
}
