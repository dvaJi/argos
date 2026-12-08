import { Store } from "@tanstack/store";
import { useSelector } from "@tanstack/react-store";
import {
  LOCAL_WORKSPACE_ID,
  DEFAULT_WORKSPACE_CONFIG,
  readWorkspaceConfig,
  writeWorkspaceConfig,
  notifyWorkspaceConfigChanged,
  generateWorkspaceId,
  subscribeWorkspaceConfig,
} from "@argos/shared/workspaceConfig";
import type { WorkspaceEntry, WorkspaceConfig } from "@argos/shared/workspaceConfig";
import type { ConnectionState } from "@argos/shared-contracts/connection";

export type { WorkspaceEntry };

const workspaceStore = new Store<WorkspaceConfig>({
  ...DEFAULT_WORKSPACE_CONFIG,
});

const connectionStore = new Store({
  connections: {} as Record<string, ConnectionState>,
});

function persist(): void {
  writeWorkspaceConfig(workspaceStore.state);
  notifyWorkspaceConfigChanged();
}

/**
 * Every daemon-backed store (agents, projects, providers, models, MCP,
 * sessions, onboarding) was hydrated from the previous machine. Reloading is
 * the only switch that can't leave one of them pointing at the old daemon; the
 * preload reconnects to the newly active machine on load.
 */
function reloadForMachineSwitch(): void {
  // Sessions are per-machine: don't reopen a chat id the new machine lacks.
  if (window.location.hash.startsWith("#/chat")) {
    window.location.hash = "#/";
  }
  window.location.reload();
}

/** Mirror persisted machine config (written by this or another window) into the store. */
function syncFromConfig(config: WorkspaceConfig): void {
  const previousActiveId = workspaceStore.state.activeWorkspaceId;
  workspaceStore.setState(() => ({
    workspaces: config.workspaces,
    activeWorkspaceId: config.activeWorkspaceId,
  }));
  if (watching && config.activeWorkspaceId !== previousActiveId) {
    reloadForMachineSwitch();
  }
}

let watching = false;

export function initWorkspaceStore(): void {
  syncFromConfig(readWorkspaceConfig());
  if (watching) {
    return;
  }
  watching = true;
  // Machines added/renamed/switched in Settings or another window.
  subscribeWorkspaceConfig(syncFromConfig);
  // Live per-machine connection state from the desktop preload (active and
  // background connections); browser mode has no machine list.
  window.argos?.workspace?.onConnectionStatesChange?.((connections) => {
    connectionStore.setState(() => ({ connections: { ...connections } }));
  });
}

function getActiveWorkspace(state = workspaceStore.state): WorkspaceEntry | undefined {
  return state.workspaces.find((w) => w.id === state.activeWorkspaceId);
}

/** Live connection state per machine id (desktop only). */
export function getConnectionStates(): Record<string, ConnectionState> {
  return connectionStore.state.connections;
}

export function getWorkspaces(): Array<WorkspaceEntry> {
  return workspaceStore.state.workspaces;
}

export function addWorkspace(entry: Omit<WorkspaceEntry, "id" | "createdAt">): WorkspaceEntry {
  const newEntry: WorkspaceEntry = {
    ...entry,
    id: entry.mode === "local" ? LOCAL_WORKSPACE_ID : generateWorkspaceId(),
    createdAt: Date.now(),
  };

  workspaceStore.setState((prev) => ({
    ...prev,
    workspaces: [...prev.workspaces, newEntry],
  }));
  persist();
  return newEntry;
}

async function removeWorkspace(
  id: string,
  revokeRemoteSession = false,
): Promise<{ localRemoved: boolean; remoteRevoked: boolean | null }> {
  if (id === LOCAL_WORKSPACE_ID) {
    return { localRemoved: false, remoteRevoked: null };
  }

  let removal = { localRemoved: true, remoteRevoked: null as boolean | null };
  try {
    removal =
      (await window.argos?.workspace?.remove(id, revokeRemoteSession)) ??
      ({ localRemoved: true, remoteRevoked: null } as const);
  } catch (error) {
    console.warn("[workspaceStore] Preload remove failed:", error);
    removal = { localRemoved: true, remoteRevoked: revokeRemoteSession ? false : null };
  }

  workspaceStore.setState((prev) => {
    const nextWorkspaces = prev.workspaces.filter((w) => w.id !== id);
    const nextActiveId = prev.activeWorkspaceId === id ? LOCAL_WORKSPACE_ID : prev.activeWorkspaceId;
    return {
      ...prev,
      workspaces: nextWorkspaces,
      activeWorkspaceId: nextActiveId,
    };
  });
  persist();
  return removal;
}

function renameWorkspace(id: string, name: string): void {
  workspaceStore.setState((prev) => ({
    ...prev,
    workspaces: prev.workspaces.map((w) => (w.id === id ? { ...w, name } : w)),
  }));
  persist();
}

export function updateWorkspace(id: string, patch: Partial<Omit<WorkspaceEntry, "id" | "createdAt">>): void {
  workspaceStore.setState((prev) => ({
    ...prev,
    workspaces: prev.workspaces.map((workspace) => (workspace.id === id ? { ...workspace, ...patch } : workspace)),
  }));
  persist();
}

const beforeMachineSwitchHooks = new Set<() => Promise<void>>();

/**
 * Run `hook` before the active machine changes, while the route bridge still
 * points at the current machine (e.g. to write pending per-machine state).
 */
export function onBeforeMachineSwitch(hook: () => Promise<void>): () => void {
  beforeMachineSwitchHooks.add(hook);
  return () => {
    beforeMachineSwitchHooks.delete(hook);
  };
}

export async function switchWorkspace(id: string): Promise<void> {
  const target = workspaceStore.state.workspaces.find((w) => w.id === id);
  if (!target) {
    return;
  }
  if (id === workspaceStore.state.activeWorkspaceId) {
    return;
  }

  await Promise.allSettled([...beforeMachineSwitchHooks].map((hook) => hook()));

  const workspaceApi = window.argos?.workspace;
  if (workspaceApi) {
    try {
      // Persists the new active machine; the config watcher then reloads.
      await workspaceApi.switchTo(id);
    } catch (error) {
      console.warn("[workspaceStore] Preload switchTo failed:", error);
      return;
    }
  } else {
    const config = readWorkspaceConfig();
    config.activeWorkspaceId = id;
    writeWorkspaceConfig(config);
  }
  syncFromConfig(readWorkspaceConfig());
}

export function useWorkspaceStore() {
  const state = useSelector(workspaceStore);
  const connState = useSelector(connectionStore);
  return {
    ...state,
    connections: connState.connections,
    activeWorkspace: getActiveWorkspace(state),
    getWorkspace: (id: string) => state.workspaces.find((w) => w.id === id),
    getConnection: (id: string) => connState.connections[id],
    addWorkspace,
    removeWorkspace,
    renameWorkspace,
    updateWorkspace,
    switchWorkspace,
  };
}
