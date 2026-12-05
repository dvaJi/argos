import { Store } from "@tanstack/store";
import { useSelector } from "@tanstack/react-store";
import { createSessionClient } from "#api/SessionClient";
import type { PendingSessionInputRecord, SendMessageInput } from "@argos/shared/types/agent-interface";

const MAX_PENDING_INPUTS = 5;

const sessionClient = createSessionClient();

const pendingInputStore = new Store({
  currentSessionId: null as string | null,
  items: [] as Array<PendingSessionInputRecord>,
  loading: false,
  error: null as string | null,
});

const steerItems = (items = pendingInputStore.state.items) => items.filter((item) => item.mode === "steer");

export const queueItems = (items = pendingInputStore.state.items) =>
  items.filter((item) => item.mode === "queue").sort((left, right) => (left.queueOrder ?? 0) - (right.queueOrder ?? 0));

const isAtCapacity = (items = pendingInputStore.state.items) => queueItems(items).length >= MAX_PENDING_INPUTS;

/**
 * Reactive steer/queue lanes for render. The zero-argument getters above are
 * for handlers only: React Compiler caches such calls as constants.
 */
export function usePendingInputLanes() {
  const items = useSelector(pendingInputStore, (state) => state.items);
  return { steerItems: steerItems(items), queueItems: queueItems(items), atCapacity: isAtCapacity(items) };
}

export async function loadPendingInputs(sessionId: string): Promise<void> {
  const requestedId = sessionId;
  pendingInputStore.setState((prev) => ({
    ...prev,
    currentSessionId: requestedId,
    loading: true,
    error: null,
  }));
  try {
    const loadedItems = await sessionClient.listPendingInputs(requestedId);
    if (requestedId !== pendingInputStore.state.currentSessionId) {
      return;
    }
    pendingInputStore.setState((prev) => ({ ...prev, items: loadedItems }));
  } catch (error) {
    if (requestedId !== pendingInputStore.state.currentSessionId) {
      return;
    }
    pendingInputStore.setState((prev) => ({
      ...prev,
      error: `Failed to load pending inputs: ${error}`,
    }));
  } finally {
    if (requestedId === pendingInputStore.state.currentSessionId) {
      pendingInputStore.setState((prev) => ({ ...prev, loading: false }));
    }
  }
}

export async function queueInput(sessionId: string, input: string | SendMessageInput): Promise<void> {
  pendingInputStore.setState((prev) => ({ ...prev, error: null }));
  try {
    await sessionClient.queuePendingInput(sessionId, input);
    if (pendingInputStore.state.currentSessionId === sessionId) {
      await loadPendingInputs(sessionId);
    }
  } catch (error) {
    pendingInputStore.setState((prev) => ({
      ...prev,
      error: `Failed to queue message: ${error}`,
    }));
    throw error;
  }
}

export async function updateQueueInput(
  sessionId: string,
  itemId: string,
  input: string | SendMessageInput,
): Promise<void> {
  pendingInputStore.setState((prev) => ({ ...prev, error: null }));
  try {
    const updated = await sessionClient.updateQueuedInput(sessionId, itemId, input);
    pendingInputStore.setState((prev) => ({
      ...prev,
      items: prev.items.map((item) => (item.id === updated.id ? updated : item)),
    }));
    if (pendingInputStore.state.currentSessionId === sessionId) {
      await loadPendingInputs(sessionId);
    }
  } catch (error) {
    pendingInputStore.setState((prev) => ({
      ...prev,
      error: `Failed to update queued message: ${error}`,
    }));
    throw error;
  }
}

export async function moveQueueInput(sessionId: string, itemId: string, toIndex: number): Promise<void> {
  pendingInputStore.setState((prev) => ({ ...prev, error: null }));
  try {
    const updatedItems = await sessionClient.moveQueuedInput(sessionId, itemId, toIndex);
    pendingInputStore.setState((prev) => ({ ...prev, items: updatedItems }));
  } catch (error) {
    pendingInputStore.setState((prev) => ({
      ...prev,
      error: `Failed to reorder queued message: ${error}`,
    }));
    throw error;
  }
}

export async function deleteInput(sessionId: string, itemId: string): Promise<void> {
  pendingInputStore.setState((prev) => ({ ...prev, error: null }));
  try {
    await sessionClient.deletePendingInput(sessionId, itemId);
    pendingInputStore.setState((prev) => ({
      ...prev,
      items: prev.items.filter((item) => item.id !== itemId),
    }));
  } catch (error) {
    pendingInputStore.setState((prev) => ({
      ...prev,
      error: `Failed to delete pending input: ${error}`,
    }));
    throw error;
  }
}

export async function steerPendingInput(sessionId: string, itemId: string): Promise<void> {
  pendingInputStore.setState((prev) => ({ ...prev, error: null }));
  try {
    await sessionClient.steerPendingInput(sessionId, itemId);
    if (pendingInputStore.state.currentSessionId === sessionId) {
      await loadPendingInputs(sessionId);
    }
  } catch (error) {
    pendingInputStore.setState((prev) => ({
      ...prev,
      error: `Failed to steer pending input: ${error}`,
    }));
    throw error;
  }
}

export function clear(): void {
  pendingInputStore.setState(() => ({
    currentSessionId: null,
    items: [],
    loading: false,
    error: null,
  }));
}

// The daemon consumes queued inputs on its own (queue drain, steer conversion,
// cancellation) and publishes a version bump; reload the open session's queue so
// the lanes reflect what is still pending. Module scope on purpose: the listener
// lives as long as the renderer, so the unsubscribe function is not kept.
void sessionClient.onPendingInputsChanged((payload) => {
  if (!payload.sessionId || payload.sessionId !== pendingInputStore.state.currentSessionId) {
    return;
  }
  void loadPendingInputs(payload.sessionId);
});
