import { Store } from "@tanstack/store";
import type { ArgosEventPayload } from "@argos/shared-contracts/events";
import { readPersistentJson, writePersistentJson } from "@argos/shared/persistentStorage";

export type AgentPlanViewSnapshot = ArgosEventPayload<"chat.plan.updated">;

function loadCollapsedFromStorage(): Record<string, boolean> {
  const stored = readPersistentJson("agent-plan-collapsed:v1") ?? readPersistentJson("agent-plan-collapsed");
  return stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, boolean>) : {};
}

function persistCollapsed(value: Record<string, boolean>): void {
  writePersistentJson("agent-plan-collapsed:v1", value);
}

export const agentPlanStore = new Store({
  snapshots: {} as Record<string, AgentPlanViewSnapshot>,
  collapsedBySession: loadCollapsedFromStorage(),
});

export const applySnapshot = (snapshot: AgentPlanViewSnapshot): void => {
  const current = agentPlanStore.state.snapshots[snapshot.sessionId];
  if (current && current.revision >= snapshot.revision) {
    return;
  }

  agentPlanStore.setState((prev) => ({
    ...prev,
    snapshots: { ...prev.snapshots, [snapshot.sessionId]: snapshot },
  }));
};

export const clear = (sessionId: string): void => {
  if (!agentPlanStore.state.snapshots[sessionId]) {
    return;
  }
  const next = { ...agentPlanStore.state.snapshots };
  delete next[sessionId];
  agentPlanStore.setState((prev) => ({ ...prev, snapshots: next }));
};

export const isCollapsed = (sessionId: string): boolean => agentPlanStore.state.collapsedBySession[sessionId] !== false;

export const setCollapsed = (sessionId: string, collapsed: boolean): void => {
  const next = { ...agentPlanStore.state.collapsedBySession, [sessionId]: collapsed };
  persistCollapsed(next);
  agentPlanStore.setState((prev) => ({ ...prev, collapsedBySession: next }));
};

export const toggleCollapsed = (sessionId: string): void => {
  setCollapsed(sessionId, !isCollapsed(sessionId));
};
