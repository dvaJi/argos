import path from "node:path";
import { contextBridge, webUtils, webFrame, ipcRenderer, shell } from "electron";
import { exposeElectronAPI } from "@electron-toolkit/preload";
import { normalizeExternalUrl } from "@argos/shared/externalUrl";
import { classifyRemoteMachineTransportError } from "@argos/shared/remoteMachinePairing";
import type { RemoteMachinePairingErrorCode } from "@argos/shared/remoteMachinePairing";
import {
  LOCAL_WORKSPACE_ID,
  readWorkspaceConfig,
  writeWorkspaceConfig,
  notifyWorkspaceConfigChanged,
  subscribeWorkspaceConfig,
  buildRemoteWsUrl as buildWsUrl,
} from "@argos/shared/workspaceConfig";
import type { WorkspaceEntry } from "@argos/shared/workspaceConfig";
import { PERSISTENT_STORAGE_GLOBAL } from "@argos/shared/persistentStorage";

// Bridge surfaces attached to the preload window (see assignments in
// installBridge). Optional: each is only present on its own surface.
declare global {
  interface Window {
    api?: unknown;
    argos?: unknown;
    __argosDev?: unknown;
    argosStorage?: unknown;
  }
}
import { createBridge } from "./createBridge";
import { createDesktopStorage } from "./desktopStorage";
import { HybridBridge } from "./hybridBridge";
import { WebSocketBridge } from "@argos/client-sdk";
import { DAEMON_EVENTS } from "../main/events";
import type { RemotePairingProgressStage } from "@argos/shared-contracts/bridge";
import type { ConnectionState } from "@argos/shared-contracts/connection";

// Disk-backed state (machine list, UI preferences). Installed before anything
// below reads the machine list: the UI origin's localStorage is new on every
// launch (random daemon port), so it cannot hold durable state.
const desktopStorage = createDesktopStorage();
if (desktopStorage) {
  (globalThis as Record<string, unknown>)[PERSISTENT_STORAGE_GLOBAL] = desktopStorage;
}

const isDevHiddenApiEnabled = process.env.NODE_ENV === "development" || Boolean(process.env.VITE_DEV_SERVER_URL);
const DEV_WELCOME_OVERRIDE_KEY = "__argos_dev_force_welcome";
const DAEMON_PORT_CHANNEL = "get-daemon-port";

let cachedWindowId: number | undefined = undefined;
let cachedWebContentsId: number | undefined = undefined;

const api = Object.freeze({
  // Electron 44 removed the clipboard module from renderer/preload contexts —
  // clipboard operations route over IPC to the main process instead. The
  // invokes are fire-and-forget (clipboard failures are not actionable in the
  // renderer), so rejections are swallowed to avoid unhandled rejections.
  copyText: (text: string) => {
    void ipcRenderer
      .invoke("clipboard:write-text", text)
      .catch((error: unknown) => console.error("[background]", error));
  },
  copyImage: (image: string) => {
    void ipcRenderer
      .invoke("clipboard:write-image", image)
      .catch((error: unknown) => console.error("[background]", error));
  },
  readClipboardText: () => {
    return ipcRenderer.invoke("clipboard:read-text") as Promise<string>;
  },
  getPathForFile: (file: File) => {
    return webUtils.getPathForFile(file);
  },
  getWindowId: () => {
    if (cachedWindowId !== undefined) {
      return cachedWindowId;
    }
    cachedWindowId = ipcRenderer.sendSync("get-window-id");
    return cachedWindowId;
  },
  getWebContentsId: () => {
    if (cachedWebContentsId !== undefined) {
      return cachedWebContentsId;
    }
    cachedWebContentsId = ipcRenderer.sendSync("get-web-contents-id");
    return cachedWebContentsId;
  },
  openExternal: (url: string) => {
    const externalUrl = normalizeExternalUrl(url);
    if (!externalUrl) {
      console.warn("Preload: Blocked openExternal for disallowed URL:", url);
      return Promise.reject(new Error("URL protocol not allowed"));
    }
    return shell.openExternal(externalUrl);
  },
  getArch: () => process.arch,
  toRelativePath: (filePath: string, baseDir?: string) => {
    if (!baseDir) {
      return filePath;
    }

    try {
      const relative = path.relative(baseDir, filePath);
      if (relative === "" || (relative && !relative.startsWith("..") && !path.isAbsolute(relative))) {
        return relative;
      }
    } catch (error) {
      console.warn("Preload: Failed to compute relative path", filePath, baseDir, error);
    }
    return filePath;
  },
  formatPathForInput: (filePath: string) => {
    const containsSpace = /\s/.test(filePath);
    const hasDoubleQuote = filePath.includes('"');
    const hasSingleQuote = filePath.includes("'");

    if (!containsSpace && !hasDoubleQuote && !hasSingleQuote) {
      return filePath;
    }

    if (hasDoubleQuote) {
      const escaped = filePath.replaceAll('"', String.raw`\"`);
      return `"${escaped}"`;
    }

    if (containsSpace) {
      return `"${filePath}"`;
    }

    return `'${filePath.replaceAll("'", `'\\''`)}'`;
  },
});

const setDevWelcomeOverride = (enabled: boolean) => {
  try {
    if (enabled) {
      window.sessionStorage.setItem(DEV_WELCOME_OVERRIDE_KEY, "1");
    } else {
      window.sessionStorage.removeItem(DEV_WELCOME_OVERRIDE_KEY);
    }
  } catch (error) {
    console.warn("Preload: Failed to update dev welcome override:", error);
  }
};

const argosDevApi = isDevHiddenApiEnabled
  ? Object.freeze({
      goToWelcome: () => {
        setDevWelcomeOverride(true);
        window.location.hash = "/welcome";
        return true;
      },
      clearWelcomeOverride: () => {
        setDevWelcomeOverride(false);
        return true;
      },
    })
  : undefined;

const ipcBridge = createBridge(ipcRenderer);
const hybridBridge = new HybridBridge(ipcBridge);

let cachedLocalDaemonPort: number | null = null;
const workspaceConnections = new Map<string, WebSocketBridge | null>();

/**
 * Per-machine connection state for the machine switcher (active and
 * background connections alike), keyed by workspace id.
 */
const machineConnectionStates = new Map<string, ConnectionState>();
const machineConnectionUnsubscribers = new Map<string, () => void>();
const machineConnectionListeners = new Set<(states: Record<string, ConnectionState>) => void>();

function snapshotMachineConnectionStates(): Record<string, ConnectionState> {
  return Object.fromEntries(machineConnectionStates);
}

function emitMachineConnectionStates(): void {
  const snapshot = snapshotMachineConnectionStates();
  for (const listener of machineConnectionListeners) {
    try {
      listener(snapshot);
    } catch (error) {
      console.warn("[preload] machine connection listener failed:", error);
    }
  }
}

/** Store a machine's bridge and mirror its connection state. */
function setWorkspaceConnection(workspaceId: string, bridge: WebSocketBridge, mode: "local" | "remote"): void {
  machineConnectionUnsubscribers.get(workspaceId)?.();
  workspaceConnections.set(workspaceId, bridge);
  const unsubscribe = bridge.onConnectionStateChange((state) => {
    // A replaced bridge may still report while it closes; ignore it.
    if (workspaceConnections.get(workspaceId) !== bridge) {
      return;
    }
    machineConnectionStates.set(workspaceId, {
      mode,
      url: state.url ?? null,
      connected: state.connected,
      lastError: state.lastError ?? null,
      reconnectAttempt: state.reconnectAttempt,
      maxReconnectAttempts: state.maxReconnectAttempts,
      workspaceId,
    });
    emitMachineConnectionStates();
  });
  machineConnectionUnsubscribers.set(workspaceId, unsubscribe);
}

function clearWorkspaceConnection(workspaceId: string): void {
  machineConnectionUnsubscribers.get(workspaceId)?.();
  machineConnectionUnsubscribers.delete(workspaceId);
  workspaceConnections.delete(workspaceId);
  if (machineConnectionStates.delete(workspaceId)) {
    emitMachineConnectionStates();
  }
}
let localDaemonConnectInFlight: Promise<WebSocketBridge | null> | null = null;
const PAIR_REMOTE_MACHINE_CHANNEL = "pair-remote-machine";
const PAIR_REMOTE_MACHINE_PROGRESS_CHANNEL = "pair-remote-machine-progress";
const GET_REMOTE_MACHINE_CREDENTIAL_CHANNEL = "get-remote-machine-credential";
const DELETE_REMOTE_MACHINE_CREDENTIAL_CHANNEL = "delete-remote-machine-credential";

type RemotePairingResult = {
  ok: boolean;
  credentialRef?: string;
  remoteUrl?: string;
  sessionId?: string;
  environmentId?: string;
  serverVersion?: string;
  protocolVersion?: number;
  runtimeKind?: "daemon";
  capabilities?: Array<string>;
  error?: { code?: string; message?: string };
};

function pairingFailure(code: RemoteMachinePairingErrorCode, message: string): RemotePairingResult {
  return { ok: false, error: { code, message } };
}

async function verifyPairedRemoteMachine(
  result: RemotePairingResult,
  onProgress?: (stage: RemotePairingProgressStage) => void,
): Promise<RemotePairingResult> {
  if (!result.ok || !result.credentialRef || !result.remoteUrl) {
    return result;
  }

  const stored = await ipcRenderer.invoke(GET_REMOTE_MACHINE_CREDENTIAL_CHANNEL, result.credentialRef);
  if (!stored?.token) {
    await ipcRenderer.invoke(DELETE_REMOTE_MACHINE_CREDENTIAL_CHANNEL, result.credentialRef);
    return pairingFailure("secure_storage_unavailable", "Argos could not read the secure pairing credential.");
  }

  const bridge = new WebSocketBridge(buildWsUrl(result.remoteUrl), stored.token);
  let verified = false;
  let eventReady = false;
  try {
    onProgress?.("connecting");
    await bridge.connect();
    onProgress?.("events");
    const welcome = await bridge.waitForWelcome();
    eventReady = true;
    onProgress?.("handshaking");
    const environment = await bridge.invoke("connection.describeEnvironment", {
      protocolVersion: 1,
      runtimeKind: "electron",
    });
    if (!environment.compatible || environment.protocolVersion !== welcome.protocolVersion) {
      return pairingFailure("protocol_incompatible", "This server is not compatible with this version of Argos.");
    }
    if (
      environment.environmentId !== welcome.environmentId ||
      (result.environmentId && result.environmentId !== environment.environmentId)
    ) {
      return pairingFailure(
        "environment_identity_changed",
        "The server identity changed while Argos was verifying it.",
      );
    }
    onProgress?.("capabilities");
    const requiredCapabilities = ["chat", "sessions", "project-files"];
    if (!requiredCapabilities.every((capability) => environment.capabilities.includes(capability as never))) {
      return pairingFailure("capability_missing", "This server is missing a capability required by Argos Desktop.");
    }
    verified = true;
    return {
      ...result,
      environmentId: environment.environmentId,
      serverVersion: environment.serverVersion,
      protocolVersion: environment.protocolVersion,
      runtimeKind: environment.runtimeKind,
      capabilities: environment.capabilities,
    };
  } catch (error) {
    const code = eventReady
      ? "authenticated_rpc_failed"
      : error instanceof Error && error.message.includes("event readiness")
        ? "event_readiness_failed"
        : classifyRemoteMachineTransportError(error);
    return pairingFailure(code, error instanceof Error ? error.message : "Remote machine verification failed.");
  } finally {
    bridge.close();
    if (!verified) {
      await ipcRenderer.invoke(DELETE_REMOTE_MACHINE_CREDENTIAL_CHANNEL, result.credentialRef);
    }
  }
}

async function fetchLocalDaemonPort(): Promise<number | null> {
  if (cachedLocalDaemonPort !== null) {
    return cachedLocalDaemonPort;
  }
  try {
    const daemonInfo = await ipcRenderer.invoke(DAEMON_PORT_CHANNEL);
    if (daemonInfo && daemonInfo.port) {
      updateLocalDaemonPort(daemonInfo.port);
      return cachedLocalDaemonPort;
    }
  } catch (error) {
    console.warn("[preload] Failed to read daemon port:", error);
  }
  return null;
}

async function waitForLocalDaemonPort(timeoutMs = 30_000, intervalMs = 250): Promise<number | null> {
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const port = await fetchLocalDaemonPort();
    if (port) {
      return port;
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  return null;
}

function isActiveWorkspace(id: string): boolean {
  return readWorkspaceConfig().activeWorkspaceId === id;
}

/**
 * The active machine's in-flight connection attempt. Startup `invoke`s await it
 * before the bridge is connected (HybridBridge.invoke), so the UI never renders
 * against a machine it cannot reach yet. Only the attempt that still owns the
 * slot may clear it: one that settles after the user switched machines must not
 * drop the newer machine's wait.
 */
let pendingBridgeConnection: Promise<WebSocketBridge | null> | null = null;

function trackPendingConnection<P extends Promise<WebSocketBridge | null>>(
  active: boolean,
  run: P,
  onSettled?: () => void,
): P {
  // `invoke` awaits the slot only to learn the attempt settled (its own connected
  // check reports the outcome), so the slot must never reject.
  const settled: Promise<WebSocketBridge | null> | null = active
    ? run.then(
        (bridge) => bridge,
        () => null,
      )
    : null;
  if (settled) {
    pendingBridgeConnection = settled;
    hybridBridge.setPendingBridgeConnection(settled);
  }
  const tracked = run.finally(() => {
    if (settled && pendingBridgeConnection === settled) {
      pendingBridgeConnection = null;
      hybridBridge.setPendingBridgeConnection(null);
    }
    onSettled?.();
  });
  return tracked as P;
}

/**
 * Connects to a remote machine. Only the *active* machine is installed as the
 * window's route bridge; background connections (other saved machines) must
 * never take over routing, or the UI talks to a machine the user didn't pick.
 * The active machine's attempt is also what startup `invoke`s wait for.
 */
function connectToRemoteWorkspace(entry: WorkspaceEntry, throwOnFailure = false): Promise<WebSocketBridge> {
  return trackPendingConnection(isActiveWorkspace(entry.id), connectRemoteBridge(entry, throwOnFailure));
}

async function connectRemoteBridge(entry: WorkspaceEntry, throwOnFailure = false): Promise<WebSocketBridge> {
  const existing = workspaceConnections.get(entry.id);
  if (existing && existing.isConnected()) {
    if (isActiveWorkspace(entry.id)) {
      hybridBridge.setWsBridge(existing, "remote");
    }
    return existing;
  }
  if (existing) {
    existing.close();
  }

  const stored = entry.credentialRef
    ? await ipcRenderer.invoke(GET_REMOTE_MACHINE_CREDENTIAL_CHANNEL, entry.credentialRef)
    : null;
  const wsUrl = buildWsUrl(entry.remoteUrl);
  const bridge = new WebSocketBridge(wsUrl, stored?.token);
  setWorkspaceConnection(entry.id, bridge, "remote");
  if (isActiveWorkspace(entry.id)) {
    hybridBridge.setWsBridge(bridge, "remote");
  }

  try {
    await bridge.connect();
    const environment = await bridge.invoke("connection.describeEnvironment", {
      protocolVersion: 1,
      runtimeKind: "electron",
    });
    if (entry.environmentId && environment.environmentId !== entry.environmentId) {
      bridge.close();
      const config = readWorkspaceConfig();
      config.workspaces = config.workspaces.map((workspace) =>
        workspace.id === entry.id ? { ...workspace, trustState: "identity-changed" } : workspace,
      );
      writeWorkspaceConfig(config);
      notifyWorkspaceConfigChanged();
      if (isActiveWorkspace(entry.id)) {
        hybridBridge.setWsBridge(null, "remote");
      }
      throw new Error("The server identity changed. Review and pair this machine again.");
    }
    const config = readWorkspaceConfig();
    config.workspaces = config.workspaces.map((workspace) =>
      workspace.id === entry.id
        ? {
            ...workspace,
            environmentId: environment.environmentId,
            lastKnownServerVersion: environment.serverVersion,
            lastKnownProtocolVersion: environment.protocolVersion,
            lastKnownCapabilities: environment.capabilities,
            lastConnectedAt: Date.now(),
            trustState: "paired",
          }
        : workspace,
    );
    writeWorkspaceConfig(config);
    notifyWorkspaceConfigChanged();
    console.log(`[preload] Connected to remote workspace "${entry.name}" at ${wsUrl}`);
  } catch (error) {
    console.warn(`[preload] Failed to connect to remote workspace "${entry.name}":`, error);
    if (throwOnFailure) {
      throw error;
    }
  }

  return bridge;
}

async function connectToLocalDaemon(): Promise<WebSocketBridge | null> {
  if (localDaemonConnectInFlight) {
    return localDaemonConnectInFlight;
  }

  const run = (async (): Promise<WebSocketBridge | null> => {
    const existing = workspaceConnections.get(LOCAL_WORKSPACE_ID);
    if (existing && existing.isConnected()) {
      if (isActiveWorkspace(LOCAL_WORKSPACE_ID)) {
        hybridBridge.setWsBridge(existing, "local");
      }
      return existing;
    }
    if (existing) {
      existing.close();
    }

    const port = await waitForLocalDaemonPort();
    if (!port) {
      if (isActiveWorkspace(LOCAL_WORKSPACE_ID)) {
        hybridBridge.setWsBridge(null);
      }
      return null;
    }

    const wsUrl = buildWsUrl(`http://127.0.0.1:${port}`);
    const bridge = new WebSocketBridge(wsUrl);
    setWorkspaceConnection(LOCAL_WORKSPACE_ID, bridge, "local");
    // This attempt may have started while the local machine was active and waited
    // up to the port timeout; never replace or clear the bridge of the machine
    // the user switched to meanwhile.
    if (isActiveWorkspace(LOCAL_WORKSPACE_ID)) {
      hybridBridge.setWsBridge(bridge, "local");
    }

    try {
      await bridge.connect();
      console.log(`[preload] Connected to local daemon at ${wsUrl}`);
    } catch (error) {
      // Leave the bridge installed: its internal reconnect/probe loop keeps trying.
      console.warn("[preload] Failed to connect to local daemon:", error);
    }

    return bridge;
  })();

  localDaemonConnectInFlight = trackPendingConnection(isActiveWorkspace(LOCAL_WORKSPACE_ID), run, () => {
    localDaemonConnectInFlight = null;
  });

  return localDaemonConnectInFlight;
}

function updateLocalDaemonPort(port: number | null): void {
  cachedLocalDaemonPort = port;
}

function disconnectRemoteWorkspace(id: string): void {
  const adapter = workspaceConnections.get(id);
  if (adapter) {
    adapter.close();
    clearWorkspaceConnection(id);
  }
}

let appliedWorkspaceId: string | null = null;
let applyInFlight: Promise<void> | null = null;

async function applyActiveWorkspace(config?: {
  workspaces: Array<WorkspaceEntry>;
  activeWorkspaceId: string;
}): Promise<void> {
  const wc = config ?? readWorkspaceConfig();
  const active = wc.workspaces.find((w) => w.id === wc.activeWorkspaceId);
  if (!active) {
    return;
  }
  // switchTo() both notifies (which re-enters here via the config watcher) and
  // applies directly; share the in-flight connect instead of racing two bridges.
  if (applyInFlight && appliedWorkspaceId === active.id) {
    return applyInFlight;
  }
  appliedWorkspaceId = active.id;

  const run = (async () => {
    if (active.mode === "local") {
      await connectToLocalDaemon();
    } else {
      await connectToRemoteWorkspace(active);
    }
  })();
  const tracked: Promise<void> = run.finally(() => {
    if (applyInFlight === tracked) {
      applyInFlight = null;
    }
  });
  applyInFlight = tracked;
  return tracked;
}

/**
 * Follow active-machine changes made elsewhere (the settings window, another
 * main window) so every window routes to the same machine.
 */
function watchActiveWorkspace(): void {
  subscribeWorkspaceConfig((config) => {
    if (config.activeWorkspaceId !== appliedWorkspaceId) {
      void applyActiveWorkspace(config);
    }
  });
}

function initWorkspaceConnections(): void {
  const config = readWorkspaceConfig();
  for (const ws of config.workspaces) {
    if (ws.mode === "remote" && ws.id !== config.activeWorkspaceId) {
      connectToRemoteWorkspace(ws).catch((error: unknown) => console.error("[background]", error));
    }
  }
  void applyActiveWorkspace(config);
}

function bindDaemonLifecycleEvents(): void {
  ipcRenderer.on(DAEMON_EVENTS.SIDECAR_PORT_ASSIGNED, (_event, payload) => {
    if (!payload || typeof payload !== "object") {
      return;
    }
    const maybePort = (payload as { port?: unknown }).port;
    if (typeof maybePort !== "number" || !Number.isFinite(maybePort)) {
      return;
    }
    updateLocalDaemonPort(maybePort);
    void applyActiveWorkspace();
  });

  ipcRenderer.on(DAEMON_EVENTS.SIDECAR_STATUS_CHANGED, (_event, payload) => {
    if (!payload || typeof payload !== "object") {
      return;
    }
    const maybeStatus = (payload as { status?: unknown }).status;
    if (maybeStatus === "stopped" || maybeStatus === "error" || maybeStatus === "unhealthy") {
      // Keep the installed bridge so its internal reconnect/probe loop survives;
      // only forget the port. The next healthy/port event re-drives the connection.
      updateLocalDaemonPort(null);
    }
    if (maybeStatus === "healthy") {
      void applyActiveWorkspace();
    }
  });
}

/**
 * Routes the UI may call on a machine other than the active one (the update
 * dialog checks and updates every saved machine). Kept narrow on purpose: all
 * other traffic must go through the active machine's route bridge.
 */
const MACHINE_INVOKE_ALLOWLIST = new Set<string>([
  "connection.describeEnvironment",
  "daemon.getUpdateStatus",
  "daemon.applyUpdate",
  "config.getAcpState",
  "config.listAcpRegistryAgents",
  "config.refreshAcpRegistry",
  "config.updateAcpAgent",
]);

async function invokeOnMachine(workspaceId: string, routeName: string, input: unknown): Promise<unknown> {
  if (!MACHINE_INVOKE_ALLOWLIST.has(routeName)) {
    throw new Error(`Route ${routeName} cannot be invoked on a specific machine`);
  }
  let bridge = workspaceConnections.get(workspaceId) ?? null;
  if (!bridge) {
    const entry = readWorkspaceConfig().workspaces.find((workspace) => workspace.id === workspaceId);
    if (!entry) {
      throw new Error(`Unknown machine: ${workspaceId}`);
    }
    bridge =
      entry.mode === "remote" ? await connectToRemoteWorkspace(entry).catch(() => null) : await connectToLocalDaemon();
  }
  // A dropped bridge retries on a slow probe loop; try once now (e.g. right
  // after a remote daemon restarted for an update).
  if (bridge && !bridge.isConnected()) {
    await bridge.forceReconnect();
  }
  if (!bridge || !bridge.isConnected()) {
    throw new Error("Machine is offline");
  }
  return await bridge.invoke(routeName as never, input as never);
}

function buildWorkspaceApi() {
  return {
    invokeOn: (workspaceId: string, routeName: string, input: unknown): Promise<unknown> =>
      invokeOnMachine(workspaceId, routeName, input),

    getConnectionStates: (): Record<string, ConnectionState> => snapshotMachineConnectionStates(),

    onConnectionStatesChange: (listener: (states: Record<string, ConnectionState>) => void): (() => void) => {
      machineConnectionListeners.add(listener);
      listener(snapshotMachineConnectionStates());
      return () => {
        machineConnectionListeners.delete(listener);
      };
    },

    list: (): Array<WorkspaceEntry> => {
      return readWorkspaceConfig().workspaces;
    },

    getActive: (): WorkspaceEntry | undefined => {
      const config = readWorkspaceConfig();
      return config.workspaces.find((w) => w.id === config.activeWorkspaceId);
    },

    switchTo: async (workspaceId: string): Promise<void> => {
      const config = readWorkspaceConfig();
      const target = config.workspaces.find((w) => w.id === workspaceId);
      if (!target) {
        return;
      }

      config.activeWorkspaceId = workspaceId;
      writeWorkspaceConfig(config);
      notifyWorkspaceConfigChanged();
      await applyActiveWorkspace(config);
    },

    add: (entry: Omit<WorkspaceEntry, "id" | "createdAt">): WorkspaceEntry => {
      const config = readWorkspaceConfig();
      const id = entry.mode === "local" ? LOCAL_WORKSPACE_ID : `ws-${crypto.randomUUID().slice(0, 8)}`;
      const newEntry: WorkspaceEntry = { ...entry, id, createdAt: Date.now() };
      config.workspaces.push(newEntry);
      writeWorkspaceConfig(config);
      notifyWorkspaceConfigChanged();

      if (newEntry.mode === "remote") {
        connectToRemoteWorkspace(newEntry).catch((error: unknown) => console.error("[background]", error));
      }

      return newEntry;
    },

    pairRemote: async (pairingUrl: string, onProgress?: (stage: RemotePairingProgressStage) => void) => {
      const requestId = crypto.randomUUID();
      const progressListener = (
        _event: Electron.IpcRendererEvent,
        payload: { requestId?: string; stage?: RemotePairingProgressStage },
      ) => {
        if (payload?.requestId === requestId && payload.stage) {
          onProgress?.(payload.stage);
        }
      };
      ipcRenderer.on(PAIR_REMOTE_MACHINE_PROGRESS_CHANNEL, progressListener);
      try {
        const result = (await ipcRenderer.invoke(
          PAIR_REMOTE_MACHINE_CHANNEL,
          pairingUrl,
          requestId,
        )) as RemotePairingResult;
        return await verifyPairedRemoteMachine(result, onProgress);
      } finally {
        ipcRenderer.removeListener(PAIR_REMOTE_MACHINE_PROGRESS_CHANNEL, progressListener);
      }
    },

    discardCredential: async (credentialRef: string, revokeRemoteSession = true): Promise<void> => {
      await ipcRenderer.invoke(DELETE_REMOTE_MACHINE_CREDENTIAL_CHANNEL, credentialRef, revokeRemoteSession);
    },

    remove: async (
      workspaceId: string,
      revokeRemoteSession = false,
    ): Promise<{ localRemoved: boolean; remoteRevoked: boolean | null }> => {
      if (workspaceId === LOCAL_WORKSPACE_ID) {
        return { localRemoved: false, remoteRevoked: null };
      }
      const config = readWorkspaceConfig();
      const removed = config.workspaces.find((workspace) => workspace.id === workspaceId);
      config.workspaces = config.workspaces.filter((w) => w.id !== workspaceId);
      if (config.activeWorkspaceId === workspaceId) {
        config.activeWorkspaceId = LOCAL_WORKSPACE_ID;
      }
      writeWorkspaceConfig(config);
      disconnectRemoteWorkspace(workspaceId);
      let removal = { localRemoved: true, remoteRevoked: null as boolean | null };
      if (removed?.credentialRef) {
        removal = await ipcRenderer.invoke(
          DELETE_REMOTE_MACHINE_CREDENTIAL_CHANNEL,
          removed.credentialRef,
          revokeRemoteSession,
        );
      }
      notifyWorkspaceConfigChanged();
      void applyActiveWorkspace(config);
      return removal;
    },

    rename: (workspaceId: string, name: string): void => {
      const config = readWorkspaceConfig();
      const ws = config.workspaces.find((w) => w.id === workspaceId);
      if (ws) {
        ws.name = name;
        writeWorkspaceConfig(config);
        notifyWorkspaceConfigChanged();
      }
    },

    updateEndpoint: async (workspaceId: string, remoteUrl: string): Promise<void> => {
      let parsed: URL;
      try {
        parsed = new URL(remoteUrl);
      } catch {
        throw new Error("Enter a valid remote machine address, for example https://machine.local:9527.");
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("Remote machine addresses must use HTTP or HTTPS.");
      }
      parsed.username = "";
      parsed.password = "";
      parsed.search = "";
      parsed.hash = "";
      parsed.pathname = "/";
      const normalizedUrl = parsed.toString().replace(/\/$/, "");
      const config = readWorkspaceConfig();
      const workspace = config.workspaces.find((candidate) => candidate.id === workspaceId);
      if (!workspace || workspace.mode !== "remote") {
        return;
      }
      const previousWorkspace = { ...workspace };
      disconnectRemoteWorkspace(workspaceId);
      try {
        await connectToRemoteWorkspace({ ...workspace, remoteUrl: normalizedUrl }, true);
      } catch (error) {
        disconnectRemoteWorkspace(workspaceId);
        await connectToRemoteWorkspace(previousWorkspace);
        throw error;
      }
      const verifiedConfig = readWorkspaceConfig();
      const verifiedWorkspace = verifiedConfig.workspaces.find((candidate) => candidate.id === workspaceId);
      if (verifiedWorkspace?.mode === "remote") {
        verifiedWorkspace.remoteUrl = normalizedUrl;
        writeWorkspaceConfig(verifiedConfig);
        notifyWorkspaceConfigChanged();
      }
    },
  };
}

exposeElectronAPI();

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld("api", api);
    contextBridge.exposeInMainWorld("argos", {
      invoke: hybridBridge.invoke.bind(hybridBridge),
      on: hybridBridge.on.bind(hybridBridge),
      connection: {
        getState: () => hybridBridge.getConnectionState(),
        onStateChange: (listener: (state: any) => void) => hybridBridge.onConnectionStateChange(listener),
        retryConnection: () => hybridBridge.retryConnection(),
      },
      workspace: buildWorkspaceApi(),
    });
    if (desktopStorage) {
      contextBridge.exposeInMainWorld(PERSISTENT_STORAGE_GLOBAL, desktopStorage);
    }
    if (argosDevApi) {
      contextBridge.exposeInMainWorld("__argosDev", argosDevApi);
    }
  } catch (error) {
    console.error("Preload: Failed to expose API via contextBridge:", error);
  }
} else {
  window.api = api;
  const argosSurface = {
    invoke: hybridBridge.invoke.bind(hybridBridge),
    on: hybridBridge.on.bind(hybridBridge),
    connection: {
      getState: () => hybridBridge.getConnectionState(),
      onStateChange: (listener: (state: any) => void) => hybridBridge.onConnectionStateChange(listener),
      retryConnection: () => hybridBridge.retryConnection(),
    },
    workspace: buildWorkspaceApi(),
  };
  window.argos = argosSurface;
  if (argosDevApi) {
    window.__argosDev = argosDevApi;
  }
}

/**
 * Manual retry target: the machine that is active, never a hardcoded local daemon.
 * Reaches here only when no bridge is installed (an installed bridge reconnects
 * itself in HybridBridge.retryConnection).
 */
function reconnectActiveWorkspace(): void {
  const config = readWorkspaceConfig();
  const active = config.workspaces.find((w) => w.id === config.activeWorkspaceId);
  if (active && active.mode === "remote") {
    void connectToRemoteWorkspace(active);
    return;
  }
  void connectToLocalDaemon();
}

hybridBridge.setRetryHandler(() => {
  reconnectActiveWorkspace();
});
bindDaemonLifecycleEvents();
initWorkspaceConnections();
watchActiveWorkspace();

window.addEventListener("DOMContentLoaded", () => {
  cachedWebContentsId = ipcRenderer.sendSync("get-web-contents-id");
  cachedWindowId = ipcRenderer.sendSync("get-window-id");
  console.log("Preload: Initialized with WebContentsId:", cachedWebContentsId, "WindowId:", cachedWindowId);
  webFrame.setVisualZoomLevelLimits(1, 1);
});
