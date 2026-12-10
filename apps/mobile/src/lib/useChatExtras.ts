import { useCallback, useEffect, useRef, useState } from "react";
import { approvePlan, fetchAcpModeOption, fetchAgentMode, fetchPlan, setAcpMode, setAgentMode } from "./agentMode";
import type { AgentMode, SessionPlan } from "./agentMode";
import type { ArgosClient } from "./argos";
import type { AcpModelOption } from "./models";
import { listPendingInputs, queuedMessages, queueMessage, removeQueued, steerQueued } from "./pendingInputs";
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
  const [acpModeFor, setAcpModeState] = useState<{ sessionId: string; option: AcpModelOption | null } | null>(null);
  const acpMode = acpModeFor?.sessionId === sessionId ? acpModeFor.option : null;
  const [plan, setPlan] = useState<SessionPlan | null>(null);
  const [queue, setQueue] = useState<Array<QueuedMessage>>([]);
  const [undo, setUndo] = useState<UndoState | null>(null);
  // Only the newest load may apply its results.
  const loadId = useRef(0);

  const reload = useCallback(() => {
    if (!sessionId || !agentType) {
      return;
    }
    loadId.current += 1;
    const id = loadId.current;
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
    } else if (!busy) {
      // An ACP agent's options exist once its session runs; read them between turns.
      fetchAcpModeOption(client, sessionId)
        .then(keep((option) => setAcpModeState({ sessionId, option })))
        .catch(warn("fetchAcpModeOption"));
    }
    listPendingInputs(client, sessionId)
      .then(keep((items: Array<PendingInput>) => setQueue(queuedMessages(items))))
      .catch(warn("listPendingInputs"));
  }, [client, sessionId, agentType, busy]);

  // Load on open and again whenever a turn starts or ends.
  useEffect(() => {
    reload();
    return () => {
      loadId.current += 1;
    };
  }, [reload]);

  useEffect(() => {
    if (!sessionId) {
      return;
    }
    return client.onEvent((name, payload) => {
      if (name === "sessions.pendingInputs.changed" && payload?.sessionId === sessionId) {
        if (Array.isArray(payload.items)) {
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

  const changeAcpMode = useCallback(
    async (value: string) => {
      if (!sessionId || !acpMode) {
        return;
      }
      const option = await setAcpMode(client, sessionId, acpMode, value);
      setAcpModeState((current) => (current?.sessionId === sessionId ? { sessionId, option } : current));
    },
    [client, sessionId, acpMode],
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
    acpMode,
    plan,
    queue,
    canUndo: undo?.available === true && undo.userMessageId !== null,
    changeMode,
    changeAcpMode,
    approve,
    queueText,
    sendQueuedNow,
    removeQueuedItem,
    undoLastTurn,
    redo,
    reload,
  };
}
