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

  class MockWebSocketBridge {
    private connected = false;
    readonly close = vi.fn(() => {
      this.connected = false;
    });
    constructor(readonly url: string) {}
    async connect(): Promise<void> {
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

  return { config, MockWebSocketBridge, hybridBridge, MockHybridBridge };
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
      if (channel === "get-daemon-port") return Promise.resolve({ port: 4321, host: "127.0.0.1" });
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

type WorkspaceApi = { switchTo: (id: string) => Promise<void> };

describe("preload machine activation", () => {
  beforeEach(() => {
    vi.resetModules();
    state.config.activeWorkspaceId = "local";
    state.hybridBridge.setWsBridge.mockClear();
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
});
