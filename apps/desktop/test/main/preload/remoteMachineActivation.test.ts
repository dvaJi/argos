// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const REMOTE_URL = "ws://mini-pc:9527";
const LOCAL_URL = "ws://127.0.0.1:4321";

const state = vi.hoisted(() => {
  const config = {
    activeWorkspaceId: "local",
    workspaces: [
      { id: "local", name: "This computer", mode: "local", remoteUrl: "", createdAt: 0 },
      {
        id: "ws-remote",
        name: "Mini PC",
        mode: "remote",
        remoteUrl: "http://mini-pc:9527",
        createdAt: 1,
        credentialRef: "cred-1",
        environmentId: "env-1",
        trustState: "paired",
      },
    ],
  };

  // Per-test knobs: resolve the local daemon port late, hold the remote connect
  // open, and inspect the bridges the preload created.
  const harness = {
    daemonPort: null as null | Promise<{ port: number | null; host: string }>,
    remoteConnect: null as null | Promise<void>,
    bridges: [] as Array<{ url: string; isConnected: () => boolean; close: () => void }>,
  };

  class MockWebSocketBridge {
    private connected = false;
    readonly close = vi.fn(() => {
      this.connected = false;
    });
    constructor(readonly url: string) {
      harness.bridges.push({ url, isConnected: () => this.isConnected(), close: this.close });
    }
    async connect(): Promise<void> {
      if (this.url === "ws://mini-pc:9527" && harness.remoteConnect) await harness.remoteConnect;
      this.connected = true;
    }
    async invoke(): Promise<unknown> {
      return { environmentId: "env-1", serverVersion: "0.8.0", protocolVersion: 1, capabilities: [] };
    }
    getUrl(): string {
      return this.url;
    }
    isConnected(): boolean {
      return this.connected;
    }
    onConnectionStateChange(): () => void {
      return () => {};
    }
  }

  const hybridBridge = {
    setWsBridge: vi.fn(),
    setPendingBridgeConnection: vi.fn(),
    setRetryHandler: vi.fn(),
    invoke: vi.fn(),
    on: vi.fn(() => () => {}),
    getConnectionState: vi.fn(),
    onConnectionStateChange: vi.fn(() => () => {}),
  };

  class MockHybridBridge {
    constructor() {
      return hybridBridge as any;
    }
  }

  return { config, harness, MockWebSocketBridge, hybridBridge, MockHybridBridge };
});

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
  webFrame: { setVisualZoomLevelLimits: vi.fn() },
  shell: { openExternal: vi.fn() },
  ipcRenderer: {
    on: vi.fn(),
    removeListener: vi.fn(),
    sendSync: vi.fn(),
    invoke: vi.fn((channel: string) => {
      if (channel === "get-daemon-port") {
        return state.harness.daemonPort ?? Promise.resolve({ port: 4321, host: "127.0.0.1" });
      }
      if (channel === "get-remote-machine-credential") return Promise.resolve({ token: "token" });
      return Promise.resolve(null);
    }),
  },
}));

vi.mock("@electron-toolkit/preload", () => ({ exposeElectronAPI: vi.fn() }));
vi.mock("@argos/shared/externalUrl", () => ({ normalizeExternalUrl: (url: string) => url }));
vi.mock("@argos/shared/workspaceConfig", () => ({
  LOCAL_WORKSPACE_ID: "local",
  readWorkspaceConfig: () => structuredClone(state.config),
  writeWorkspaceConfig: (next: typeof state.config) => {
    state.config.activeWorkspaceId = next.activeWorkspaceId;
    state.config.workspaces = next.workspaces;
  },
  notifyWorkspaceConfigChanged: vi.fn(),
  subscribeWorkspaceConfig: vi.fn(() => () => {}),
  buildRemoteWsUrl: (remoteUrl: string) => `ws://${remoteUrl.replace(/^https?:\/\//, "")}`,
}));
vi.mock("#/events", () => ({
  DAEMON_EVENTS: {
    SIDECAR_PORT_ASSIGNED: "daemon.sidecar.portAssigned",
    SIDECAR_STATUS_CHANGED: "daemon.sidecar.statusChanged",
  },
}));
vi.mock("../../../src/preload/createBridge", () => ({
  createBridge: vi.fn(() => ({ invoke: vi.fn(), on: vi.fn(() => () => {}) })),
}));
vi.mock("../../../src/preload/hybridBridge", () => ({ HybridBridge: state.MockHybridBridge }));
vi.mock("@argos/client-sdk", () => ({ WebSocketBridge: state.MockWebSocketBridge }));

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const installedUrls = () =>
  state.hybridBridge.setWsBridge.mock.calls.map(([bridge]) => (bridge as { url?: string } | null)?.url ?? null);

/** Every non-null pending connection the preload published, in order. */
const publishedPending = () =>
  state.hybridBridge.setPendingBridgeConnection.mock.calls.map(([pending]) => pending).filter((p) => p !== null);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const remoteBridges = () => state.harness.bridges.filter((bridge) => bridge.url === REMOTE_URL);

type WorkspaceApi = { switchTo: (id: string) => Promise<void> };

describe("preload machine activation", () => {
  beforeEach(() => {
    vi.resetModules();
    state.config.activeWorkspaceId = "local";
    state.harness.daemonPort = null;
    state.harness.remoteConnect = null;
    state.harness.bridges.length = 0;
    state.hybridBridge.setWsBridge.mockClear();
    state.hybridBridge.setPendingBridgeConnection.mockClear();
    state.hybridBridge.setRetryHandler.mockClear();
  });

  it("never routes through a saved remote machine that isn't active", async () => {
    await import("../../../src/preload/index");
    await flush();

    expect(installedUrls()).toContain(LOCAL_URL);
    expect(installedUrls()).not.toContain(REMOTE_URL);
  });

  it("routes through an already-connected remote when it becomes active, and back to local", async () => {
    await import("../../../src/preload/index");
    await flush();
    const workspace = (window as unknown as { argos: { workspace: WorkspaceApi } }).argos.workspace;

    // The remote was pre-connected in the background at startup.
    await workspace.switchTo("ws-remote");
    await flush();
    expect(state.hybridBridge.setWsBridge.mock.lastCall).toEqual([
      expect.objectContaining({ url: REMOTE_URL }),
      "remote",
    ]);

    await workspace.switchTo("local");
    await flush();
    expect(state.hybridBridge.setWsBridge.mock.lastCall).toEqual([
      expect.objectContaining({ url: LOCAL_URL }),
      "local",
    ]);
  });

  it("publishes the active remote's connection attempt as the pending connection startup waits for", async () => {
    // Startup gate: the page reloads on a machine switch and mounts before the
    // remote connects. `invoke` must wait for that attempt instead of throwing.
    state.config.activeWorkspaceId = "ws-remote";
    const connecting = deferred<void>();
    state.harness.remoteConnect = connecting.promise;

    await import("../../../src/preload/index");
    await flush();

    const [pending] = publishedPending();
    expect(pending).toBeInstanceOf(Promise);
    expect(installedUrls()).toContain(REMOTE_URL);
    expect(state.hybridBridge.setPendingBridgeConnection.mock.lastCall?.[0]).toBe(pending);

    connecting.resolve();
    await flush();

    // The slot settles with the bridge (never rejects) and is then released.
    await expect(pending).resolves.toEqual(expect.objectContaining({ url: REMOTE_URL }));
    expect(state.hybridBridge.setPendingBridgeConnection.mock.lastCall).toEqual([null]);
  });

  it("never hands the pending slot to a background remote", async () => {
    await import("../../../src/preload/index");
    await flush();

    // Only the local attempt (the active machine) owns the slot; the saved
    // remote pre-connects in the background without taking it.
    expect(publishedPending()).toHaveLength(1);
  });

  it("does not let a local attempt that was still waiting for its port replace an active remote bridge", async () => {
    const port = deferred<{ port: number | null; host: string }>();
    state.harness.daemonPort = port.promise;

    await import("../../../src/preload/index");
    await flush();
    const workspace = (window as unknown as { argos: { workspace: WorkspaceApi } }).argos.workspace;

    // Switch while the local attempt is parked on the daemon port.
    await workspace.switchTo("ws-remote");
    await flush();
    expect(installedUrls()).toEqual([REMOTE_URL]);

    // The daemon comes up late: the local attempt completes but must not install.
    port.resolve({ port: 4321, host: "127.0.0.1" });
    await flush();
    expect(installedUrls()).toEqual([REMOTE_URL]);
    expect(remoteBridges()[0]?.isConnected()).toBe(true);
  });

  it("does not let a local attempt whose port wait expires clear an active remote bridge", async () => {
    vi.useFakeTimers();
    try {
      // No port ever: `waitForLocalDaemonPort` only gives up after its 30s timeout.
      state.harness.daemonPort = Promise.resolve({ port: null, host: "127.0.0.1" });

      await import("../../../src/preload/index");
      await flush();
      const workspace = (window as unknown as { argos: { workspace: WorkspaceApi } }).argos.workspace;
      await workspace.switchTo("ws-remote");
      await flush();
      expect(installedUrls()).toEqual([REMOTE_URL]);

      await vi.advanceTimersByTimeAsync(31_000);
      expect(installedUrls()).toEqual([REMOTE_URL]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the active remote's pending slot when an older local attempt settles first", async () => {
    const port = deferred<{ port: number | null; host: string }>();
    const connecting = deferred<void>();
    state.harness.daemonPort = port.promise;
    state.harness.remoteConnect = connecting.promise;

    await import("../../../src/preload/index");
    await flush();
    const workspace = (window as unknown as { argos: { workspace: WorkspaceApi } }).argos.workspace;

    // Switch without awaiting: the remote connect is held open.
    void workspace.switchTo("ws-remote");
    await flush();
    const [localSlot, remoteSlot] = publishedPending();
    expect(remoteSlot).toBeInstanceOf(Promise);

    // The local attempt settles now; it must not release the remote's slot.
    port.resolve({ port: 4321, host: "127.0.0.1" });
    await flush();
    expect(state.hybridBridge.setPendingBridgeConnection.mock.lastCall).toEqual([remoteSlot]);
    expect(localSlot).not.toBe(remoteSlot);

    connecting.resolve();
    await flush();
    expect(state.hybridBridge.setPendingBridgeConnection.mock.lastCall).toEqual([null]);
    expect(installedUrls()).toEqual([REMOTE_URL]);
  });

  it("retries the active machine instead of the local daemon", async () => {
    state.config.activeWorkspaceId = "ws-remote";
    await import("../../../src/preload/index");
    await flush();
    const retry = state.hybridBridge.setRetryHandler.mock.calls[0]?.[0] as (() => void) | undefined;

    // The installed remote bridge went away (e.g. server identity changed).
    remoteBridges()[0]?.close();
    state.hybridBridge.setWsBridge.mockClear();

    retry?.();
    await flush();

    expect(remoteBridges()).toHaveLength(2);
    expect(state.hybridBridge.setWsBridge.mock.lastCall).toEqual([
      expect.objectContaining({ url: REMOTE_URL }),
      "remote",
    ]);
    expect(installedUrls()).not.toContain(LOCAL_URL);
  });
});
