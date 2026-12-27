import { useCallback, useEffect, useRef, useState } from "react";
import { approvePlan, fetchAgentMode, fetchPlan, setAgentMode } from "./agentMode";
import type { AgentMode, SessionPlan } from "./agentMode";
import type { ArgosClient } from "./argos";
import {
  createRequestVersion,
  listPendingInputs,
  queuedMessages,
  queueMessage,
  removeQueued,
  steerQueued,
} from "./pendingInputs";
import type { PendingInput, QueuedMessage } from "./pendingInputs";
import { fetchUndoState, redoTurn, undoTurn } from "./sessionActions";
import type { UndoResult, UndoState } from "./sessionActions";

/** Events after which the chat's mode, plan, queue or undo state may have changed. */
const REFRESH_EVENTS = new Set([
  "sessions.updated",
  "chat.plan.updated",
  "chat.stream.completed",
  "chat.stream.failed",
]);

/**
 * What an open chat shows around its messages: the agent's mode, the plan waiting for approval,
 * messages queued for after the running turn, and whether the last turn can be undone.
 * Reloads between turns and when the server says something changed.
 */
export function useChatExtras(
  client: ArgosClient,
  sessionId: string | null,
  agentType: "argos" | "acp" | null,
  busy: boolean,
) {
  const [mode, setMode] = useState<AgentMode | null>(null);
  const [plan, setPlan] = useState<SessionPlan | null>(null);
  const [queue, setQueue] = useState<Array<QueuedMessage>>([]);
  const [undo, setUndo] = useState<UndoState | null>(null);
  // Only the newest load may apply its results.
  const loadId = useRef(0);
  // Queue results are also invalidated by direct `pendingInputs.changed` pushes,
  // so an older in-flight list response cannot resurrect a claimed/sent item.
  const queueVersion = useRef<ReturnType<typeof createRequestVersion> | null>(null);
  if (queueVersion.current === null) {
    queueVersion.current = createRequestVersion();
  }

  const reload = useCallback(() => {
    if (!sessionId || !agentType) {
      return;
    }
    loadId.current += 1;
    const id = loadId.current;
    const queueId = queueVersion.current!.begin();
    const keep =
      <T>(apply: (value: T) => void) =>
      (value: T) => {
        if (loadId.current === id) {
          apply(value);
        }
      };
    const warn = (what: string) => (error: unknown) => console.warn(`[chat] ${what} failed`, error);
    if (agentType === "argos") {
      fetchAgentMode(client, sessionId).then(keep(setMode)).catch(warn("fetchAgentMode"));
      fetchPlan(client, sessionId).then(keep(setPlan)).catch(warn("fetchPlan"));
      if (!busy) {
        fetchUndoState(client, sessionId).then(keep(setUndo)).catch(warn("fetchUndoState"));
      }
    }
    listPendingInputs(client, sessionId)
      .then((items: Array<PendingInput>) => {
        if (queueVersion.current!.isCurrent(queueId)) {
          setQueue(queuedMessages(items));
        }
      })
      .catch(warn("listPendingInputs"));
  }, [client, sessionId, agentType, busy]);

  // Load on open and again whenever a turn starts or ends.
  useEffect(() => {
    reload();
    return () => {
      loadId.current += 1;
      queueVersion.current!.invalidate();
    };
  }, [reload]);

  useEffect(() => {
    if (!sessionId) {
      return;
    }
    const offEvents = client.onEvent((name, payload) => {
      if (name === "sessions.pendingInputs.changed" && payload?.sessionId === sessionId) {
        if (Array.isArray(payload.items)) {
          queueVersion.current!.invalidate();
          setQueue(queuedMessages(payload.items as Array<PendingInput>));
        } else {
          reload();
        }
      } else if (
        REFRESH_EVENTS.has(name) &&
        (payload?.sessionId === sessionId ||
          (Array.isArray(payload?.sessionIds) && (payload.sessionIds as Array<string>).includes(sessionId)))
      ) {
        reload();
      }
    });
    // Reconcile after a reconnect: a delete/drain event during the gap was missed.
    const offStatus = client.onStatus((next) => {
      if (next === "online") {
        reload();
      }
    });
    return () => {
      offEvents();
      offStatus();
    };
  }, [client, sessionId, reload]);

  const changeMode = useCallback(
    async (next: AgentMode) => {
      if (!sessionId) {
        return;
      }
      setMode(next);
      // Reload either way: on failure the stored mode shows again.
      await setAgentMode(client, sessionId, next).finally(reload);
    },
    [client, sessionId, reload],
  );

  const approve = useCallback(
    async (how: "auto" | "manual") => {
      if (sessionId) {
        await approvePlan(client, sessionId, how);
        setMode(how);
        reload();
      }
    },
    [client, sessionId, reload],
  );

  const queueText = useCallback(
    async (text: string) => {
      if (sessionId) {
        await queueMessage(client, sessionId, text);
        reload();
      }
    },
    [client, sessionId, reload],
  );

  const sendQueuedNow = useCallback(
    async (itemId: string) => {
      if (sessionId) {
        await steerQueued(client, sessionId, itemId);
        reload();
      }
    },
    [client, sessionId, reload],
  );

  const removeQueuedItem = useCallback(
    async (itemId: string) => {
      if (sessionId) {
        queueVersion.current!.invalidate();
        setQueue((items) => items.filter((item) => item.id !== itemId));
        await removeQueued(client, sessionId, itemId);
      }
    },
    [client, sessionId],
  );

  const undoLastTurn = useCallback(async (): Promise<UndoResult | null> => {
    if (!sessionId || !undo?.available || !undo.userMessageId) {
      return null;
    }
    const result = await undoTurn(client, sessionId, undo.userMessageId);
    reload();
    return result;
  }, [client, sessionId, undo, reload]);

  const redo = useCallback(
    async (userMessageId: string) => {
      if (sessionId) {
        await redoTurn(client, sessionId, userMessageId);
        reload();
      }
    },
    [client, sessionId, reload],
  );

  return {
    mode,
    plan,
    queue,
    canUndo: undo?.available === true && undo.userMessageId !== null,
    changeMode,
    approve,
    queueText,
    sendQueuedNow,
    removeQueuedItem,
    undoLastTurn,
    redo,
    reload,
  };
}
