// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WORKSPACE_CONFIG_STORAGE_KEY,
  notifyWorkspaceConfigChanged,
  readWorkspaceConfig,
  writeWorkspaceConfig,
} from "@argos/shared/workspaceConfig";

type Call = { machine: string; route: string; input: unknown };

const upgradeState = {
  updateInfo: null as { version: string } | null,
  updateProgress: null,
  updateError: null as string | null,
};
let appUpdateState = "idle";
const restartToUpdate = vi.fn<() => Promise<boolean>>(async () => true);

vi.mock("#/stores/upgrade", async () => {
  const { Store } = await import("@tanstack/store");
  const store = new Store(upgradeState);
  return {
    desktopUpgrade: {
      store,
      getUpdateState: () => appUpdateState,
      checkUpdate: vi.fn<() => Promise<void>>(),
      startDownload: vi.fn<() => Promise<boolean>>(async () => true),
      restartToUpdate,
    },
  };
});

const agent = (id: string, installed: string, latest: string) => ({
  id,
  name: id,
  version: latest,
  distribution: { binary: {} },
  source: "registry",
  installState: { status: "installed", version: installed },
});

function installBridge(calls: Call[], handlers: Record<string, Record<string, (input: unknown) => unknown>>) {
  const invokeOn = vi.fn<(machine: string, route: string, input: unknown) => Promise<unknown>>(
    async (machine, route, input) => {
      calls.push({ machine, route, input });
      const handler = handlers[machine]?.[route];
      if (!handler) throw new Error(`unexpected ${machine} ${route}`);
      return handler(input);
    },
  );
  (window as any).argos = {
    invoke: vi.fn<() => Promise<unknown>>(),
    on: vi.fn<() => () => void>(() => () => {}),
    workspace: { invokeOn },
  };
}

function addRemote(): void {
  const config = readWorkspaceConfig();
  config.workspaces.push({
    id: "ws-mini",
    name: "Mini PC",
    mode: "remote",
    remoteUrl: "http://mini:9527",
    createdAt: 1,
    trustState: "paired",
  });
  writeWorkspaceConfig(config);
  notifyWorkspaceConfigChanged();
}

const daemonStatus = (current: string, latest: string, extra: Record<string, unknown> = {}) => ({
  status: {
    currentVersion: current,
    latestVersion: latest,
    hasUpdate: current !== latest,
    installKind: "standalone",
    canSelfUpdate: true,
    supervised: true,
    releaseUrl: null,
    ...extra,
  },
});

describe("update center", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useRealTimers();
    localStorage.removeItem(WORKSPACE_CONFIG_STORAGE_KEY);
    upgradeState.updateInfo = null;
    appUpdateState = "idle";
    restartToUpdate.mockClear();
  });

  afterEach(() => {
    localStorage.removeItem(WORKSPACE_CONFIG_STORAGE_KEY);
    delete (window as any).argos;
  });

  it("lists machines with Argos and agent updates and skips up-to-date ones", async () => {
    addRemote();
    const calls: Call[] = [];
    installBridge(calls, {
      local: {
        "connection.describeEnvironment": () => ({ serverVersion: "0.9.0" }),
        "config.listAcpRegistryAgents": () => ({ agents: [agent("opencode", "1.0.0", "1.1.0")] }),
      },
      "ws-mini": {
        "daemon.getUpdateStatus": () => daemonStatus("0.9.0", "0.9.1"),
        "config.listAcpRegistryAgents": () => ({ agents: [agent("codex", "2.0.0", "2.0.0")] }),
      },
    });
    const center = await import("./updateCenter");
    await center.refreshUpdates();

    const state = await readRows(center);
    const local = state.find((row) => row.machineId === "local")!;
    const mini = state.find((row) => row.machineId === "ws-mini")!;
    expect(local.argos).toBeNull();
    expect(local.agents).toEqual([{ id: "opencode", name: "opencode", fromVersion: "1.0.0", toVersion: "1.1.0" }]);
    expect(mini.argos).toMatchObject({ kind: "daemon", currentVersion: "0.9.0", latestVersion: "0.9.1" });
    expect(mini.agents).toEqual([]);
    expect(state.every(center.rowIsActionable)).toBe(true);
  });

  it("flags daemons that predate the update routes for a manual update", async () => {
    addRemote();
    installBridge([], {
      local: {
        "connection.describeEnvironment": () => ({ serverVersion: "0.9.1" }),
        "config.listAcpRegistryAgents": () => ({ agents: [] }),
        "daemon.getUpdateStatus": () => daemonStatus("0.9.1", "0.9.1", { installKind: "bundled" }),
      },
      "ws-mini": {
        "daemon.getUpdateStatus": () => {
          throw new Error("Unknown route: daemon.getUpdateStatus");
        },
        "connection.describeEnvironment": () => ({ serverVersion: "0.9.0" }),
        "config.listAcpRegistryAgents": () => ({ agents: [] }),
      },
    });
    const center = await import("./updateCenter");
    await center.refreshUpdates();
    const mini = (await readRows(center)).find((row) => row.machineId === "ws-mini")!;
    expect(mini.online).toBe(true);
    expect(mini.argos).toMatchObject({
      kind: "daemon",
      currentVersion: "0.9.0",
      latestVersion: "0.9.1",
      canSelfUpdate: false,
      legacy: true,
    });
    expect(center.rowHasUpdates(mini)).toBe(true);
    expect(center.rowIsActionable(mini)).toBe(false);
  });

  it("marks unreachable machines offline without failing the others", async () => {
    addRemote();
    installBridge([], {
      local: {
        "connection.describeEnvironment": () => ({ serverVersion: "0.9.0" }),
        "config.listAcpRegistryAgents": () => ({ agents: [] }),
      },
    });
    const center = await import("./updateCenter");
    await center.refreshUpdates();
    const state = await readRows(center);
    expect(state.find((row) => row.machineId === "ws-mini")?.online).toBe(false);
    expect(state.find((row) => row.machineId === "local")?.online).toBe(true);
  });

  it("updates agents before the daemon and restarts the app last", async () => {
    addRemote();
    upgradeState.updateInfo = { version: "0.9.1" };
    appUpdateState = "ready_to_install";
    const calls: Call[] = [];
    let miniVersion = "0.9.0";
    installBridge(calls, {
      local: {
        "connection.describeEnvironment": () => ({ serverVersion: "0.9.0" }),
        "config.listAcpRegistryAgents": () => ({ agents: [agent("opencode", "1.0.0", "1.1.0")] }),
        "config.updateAcpAgent": () => ({ installState: { status: "installed" } }),
      },
      "ws-mini": {
        "daemon.getUpdateStatus": () => daemonStatus(miniVersion, "0.9.1"),
        "config.listAcpRegistryAgents": () => ({ agents: [agent("codex", "2.0.0", "2.1.0")] }),
        "config.updateAcpAgent": () => ({ installState: { status: "installed" } }),
        "daemon.applyUpdate": () => {
          miniVersion = "0.9.1";
          return {
            updated: true,
            fromVersion: "0.9.0",
            toVersion: "0.9.1",
            webUpdated: true,
            restarting: false,
            restartHint: null,
          };
        },
      },
    });
    const center = await import("./updateCenter");
    await center.refreshUpdates();
    await center.runAllUpdates();

    const mini = calls.filter((call) => call.machine === "ws-mini").map((call) => call.route);
    expect(mini.indexOf("config.updateAcpAgent")).toBeLessThan(mini.indexOf("daemon.applyUpdate"));
    expect(calls.some((call) => call.machine === "local" && call.route === "config.updateAcpAgent")).toBe(true);
    expect(restartToUpdate).toHaveBeenCalledTimes(1);
    const state = await readRows(center);
    expect(state.find((row) => row.machineId === "ws-mini")?.run).toEqual({ state: "done", message: null });
  });

  it("does not restart the app when its agent updates fail", async () => {
    upgradeState.updateInfo = { version: "0.9.1" };
    appUpdateState = "ready_to_install";
    installBridge([], {
      local: {
        "connection.describeEnvironment": () => ({ serverVersion: "0.9.0" }),
        "config.listAcpRegistryAgents": () => ({ agents: [agent("opencode", "1.0.0", "1.1.0")] }),
        "config.updateAcpAgent": () => ({ installState: { status: "error", error: "boom" } }),
      },
    });
    const center = await import("./updateCenter");
    await center.refreshUpdates();
    await center.runAllUpdates();

    expect(restartToUpdate).not.toHaveBeenCalled();
    const state = await readRows(center);
    expect(state[0].run).toEqual({ state: "error", message: "opencode: boom" });
  });
});

async function readRows(center: typeof import("./updateCenter")) {
  return center.getUpdateCenterState().rows;
}
