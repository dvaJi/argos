// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WORKSPACE_CONFIG_STORAGE_KEY,
  notifyWorkspaceConfigChanged,
  readWorkspaceConfig,
  writeWorkspaceConfig,
} from "@argos/shared/workspaceConfig";

const reload = vi.fn<() => void>();

function addRemoteMachine(active: boolean): void {
  const config = readWorkspaceConfig();
  config.workspaces.push({
    id: "ws-mini",
    name: "Mini PC",
    mode: "remote",
    remoteUrl: "http://mini-pc:9527",
    createdAt: 1,
    trustState: "paired",
  });
  if (active) {
    config.activeWorkspaceId = "ws-mini";
  }
  writeWorkspaceConfig(config);
  notifyWorkspaceConfigChanged();
}

describe("workspace store", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.removeItem(WORKSPACE_CONFIG_STORAGE_KEY);
    reload.mockClear();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { hash: "#/chat?sessionId=abc", reload },
    });
  });

  afterEach(() => {
    localStorage.removeItem(WORKSPACE_CONFIG_STORAGE_KEY);
  });

  it("picks up machines added from another window (e.g. Settings)", async () => {
    // oxlint-disable-next-line landmines/no-cold-import-in-test -- fresh workspace module state per test
    const { initWorkspaceStore, getWorkspaces } = await import("./workspace");
    initWorkspaceStore();

    addRemoteMachine(false);

    expect(getWorkspaces().map((workspace) => workspace.id)).toContain("ws-mini");
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads onto a fresh route when the active machine changes elsewhere", async () => {
    // oxlint-disable-next-line landmines/no-cold-import-in-test -- fresh workspace module state per test
    const { initWorkspaceStore } = await import("./workspace");
    initWorkspaceStore();

    addRemoteMachine(true);

    expect(reload).toHaveBeenCalled();
    expect(window.location.hash).toBe("#/");
  });

  it("runs before-switch hooks while still on the current machine", async () => {
    // oxlint-disable-next-line landmines/no-cold-import-in-test -- fresh workspace module state per test
    const { initWorkspaceStore, onBeforeMachineSwitch, switchWorkspace } = await import("./workspace");
    addRemoteMachine(false);
    initWorkspaceStore();
    const order: Array<string> = [];
    onBeforeMachineSwitch(async () => {
      order.push(`hook:${readWorkspaceConfig().activeWorkspaceId}`);
    });
    reload.mockImplementation(() => order.push("reload"));

    await switchWorkspace("ws-mini");

    expect(order).toEqual(["hook:local", "reload"]);
    reload.mockReset();
  });

  it("mirrors per-machine connection state from the preload", async () => {
    let emit: (states: Record<string, unknown>) => void = () => {};
    (window as any).argos = {
      workspace: {
        onConnectionStatesChange: (listener: (states: Record<string, unknown>) => void) => {
          emit = listener;
          listener({});
          return () => {};
        },
      },
    };
    try {
      // oxlint-disable-next-line landmines/no-cold-import-in-test -- fresh workspace module state per test
      const { initWorkspaceStore, getConnectionStates } = await import("./workspace");
      initWorkspaceStore();
      expect(getConnectionStates()).toEqual({});

      const mini = { mode: "remote", url: "ws://mini", connected: true, lastError: null, workspaceId: "ws-mini" };
      emit({ "ws-mini": mini });
      expect(getConnectionStates()["ws-mini"]).toEqual(mini);
    } finally {
      delete (window as any).argos;
    }
  });
});
