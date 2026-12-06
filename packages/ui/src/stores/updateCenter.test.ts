// @vitest-environment jsdom
/* oxlint-disable landmines/no-cold-import-in-test -- these tests intentionally import a fresh updateCenter module instance per test */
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
const checkUpdate = vi.fn<() => Promise<string>>(async () => "idle");

vi.mock("#/stores/upgrade", async () => {
  const { Store } = await import("@tanstack/store");
  const store = new Store(upgradeState);
  return {
    desktopUpgrade: {
      store,
      getUpdateState: () => appUpdateState,
      checkUpdate,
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

type Handlers = Record<string, Record<string, (input: unknown) => unknown>>;

/** Route dispatch shared by `invoke` (browser row) and `workspace.invokeOn` (machines). */
function dispatcher(calls: Array<Call>, handlers: Handlers) {
  return async (machine: string, route: string, input: unknown) => {
    calls.push({ machine, route, input });
    const handler = handlers[machine]?.[route];
    if (!handler) {
      throw new Error(`unexpected ${machine} ${route}`);
    }
    return handler(input);
  };
}

function installBridge(calls: Array<Call>, handlers: Handlers) {
  const dispatch = dispatcher(calls, handlers);
  const invokeOn = vi.fn<(machine: string, route: string, input: unknown) => Promise<unknown>>(dispatch);
  (window as any).argos = {
    invoke: vi.fn<(route: string, input: unknown) => Promise<unknown>>((route, input) =>
      dispatch("browser", route, input),
    ),
    on: vi.fn<() => () => void>(() => () => {}),
    workspace: { invokeOn },
  };
}

/** Browser mode has a single row, served through `bridge.invoke`. */
function installBrowserBridge(calls: Array<Call>, handlers: Handlers) {
  const dispatch = dispatcher(calls, handlers);
  (window as any).__argosRuntimeKind = "browser";
  (window as any).argos = {
    invoke: vi.fn<(route: string, input: unknown) => Promise<unknown>>((route, input) =>
      dispatch("browser", route, input),
    ),
    on: vi.fn<() => () => void>(() => () => {}),
  };
}

/** Let fire-and-forget work (the re-check after a run) finish. */
const settle = async (center: typeof import("./updateCenter")) => {
  for (let i = 0; i < 20 && (center.getUpdateCenterState().checking || center.getUpdateCenterState().running); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await new Promise((resolve) => setTimeout(resolve, 5));
};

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
    restartToUpdate.mockReset();
    checkUpdate.mockClear();
    delete (window as any).__argosRuntimeKind;
  });

  afterEach(() => {
    localStorage.removeItem(WORKSPACE_CONFIG_STORAGE_KEY);
    delete (window as any).argos;
    delete (window as any).__argosRuntimeKind;
  });

  it("lists machines with Argos and agent updates and skips up-to-date ones", async () => {
    addRemote();
    const calls: Array<Call> = [];
    installBridge(calls, {
      local: {
        "connection.describeEnvironment": () => ({ serverVersion: "0.9.0" }),
        "config.refreshAcpRegistry": () => ({ agents: [agent("opencode", "1.0.0", "1.1.0")] }),
      },
      "ws-mini": {
        "daemon.getUpdateStatus": () => daemonStatus("0.9.0", "0.9.1"),
        "config.refreshAcpRegistry": () => ({ agents: [agent("codex", "2.0.0", "2.0.0")] }),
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
        "config.refreshAcpRegistry": () => ({ agents: [] }),
        "daemon.getUpdateStatus": () => daemonStatus("0.9.1", "0.9.1", { installKind: "bundled" }),
      },
      "ws-mini": {
        "daemon.getUpdateStatus": () => {
          throw new Error("Unknown route: daemon.getUpdateStatus");
        },
        "connection.describeEnvironment": () => ({ serverVersion: "0.9.0" }),
        "config.refreshAcpRegistry": () => ({ agents: [] }),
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
        "config.refreshAcpRegistry": () => ({ agents: [] }),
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
    const calls: Array<Call> = [];
    let miniVersion = "0.9.0";
    installBridge(calls, {
      local: {
        "connection.describeEnvironment": () => ({ serverVersion: "0.9.0" }),
        "config.refreshAcpRegistry": () => ({ agents: [agent("opencode", "1.0.0", "1.1.0")] }),
        "config.updateAcpAgent": () => ({ installState: { status: "installed" } }),
      },
      "ws-mini": {
        "daemon.getUpdateStatus": () => daemonStatus(miniVersion, "0.9.1"),
        "config.refreshAcpRegistry": () => ({ agents: [agent("codex", "2.0.0", "2.1.0")] }),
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

    const mini = calls.flatMap((call) => (call.machine === "ws-mini" ? [call.route] : []));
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
        "config.refreshAcpRegistry": () => ({ agents: [agent("opencode", "1.0.0", "1.1.0")] }),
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

  it("refreshes the ACP registry and asks the desktop updater only on an explicit re-check", async () => {
    addRemote();
    const calls: Array<Call> = [];
    installBridge(calls, {
      local: {
        "connection.describeEnvironment": () => ({ serverVersion: "0.9.0" }),
        "config.refreshAcpRegistry": () => ({ agents: [] }),
      },
      "ws-mini": {
        "daemon.getUpdateStatus": () => daemonStatus("0.9.0", "0.9.0"),
        "config.refreshAcpRegistry": () => ({ agents: [] }),
      },
    });
    const center = await import("./updateCenter");

    await center.refreshUpdates();
    expect(checkUpdate).not.toHaveBeenCalled();
    expect(calls.flatMap((call) => (call.route === "config.refreshAcpRegistry" ? [call.input] : []))).toEqual([
      { force: false },
      { force: false },
    ]);

    await center.refreshUpdates({ force: true });
    expect(checkUpdate).toHaveBeenCalledTimes(1);
    expect(
      calls.flatMap((call) => (call.route === "config.refreshAcpRegistry" ? [[call.machine, call.input]] : [])),
    ).toEqual([
      ["local", { force: false }],
      ["ws-mini", { force: false }],
      ["local", { force: true }],
      ["ws-mini", { force: true }],
    ]);
  });

  it("lists agents from the loaded registry on daemons without the refresh route", async () => {
    addRemote();
    installBridge([], {
      local: {
        "connection.describeEnvironment": () => ({ serverVersion: "0.9.0" }),
        "config.refreshAcpRegistry": () => ({ agents: [] }),
      },
      "ws-mini": {
        "daemon.getUpdateStatus": () => daemonStatus("0.9.0", "0.9.0"),
        "config.refreshAcpRegistry": () => {
          throw new Error("Unknown route: config.refreshAcpRegistry");
        },
        "config.listAcpRegistryAgents": () => ({ agents: [agent("codex", "2.0.0", "2.1.0")] }),
      },
    });
    const center = await import("./updateCenter");
    await center.refreshUpdates();

    const mini = (await readRows(center)).find((row) => row.machineId === "ws-mini")!;
    expect(mini.agents).toEqual([{ id: "codex", name: "codex", fromVersion: "2.0.0", toVersion: "2.1.0" }]);
  });

  it("re-checks after a run so finished updates are no longer offered, keeping the run results", async () => {
    addRemote();
    let miniVersion = "0.9.0";
    let codexInstalled = "2.0.0";
    const calls: Array<Call> = [];
    installBridge(calls, {
      local: {
        "connection.describeEnvironment": () => ({ serverVersion: "0.9.0" }),
        "config.refreshAcpRegistry": () => ({ agents: [] }),
      },
      "ws-mini": {
        "daemon.getUpdateStatus": () => daemonStatus(miniVersion, "0.9.1"),
        "config.refreshAcpRegistry": () => ({
          agents: [agent("codex", codexInstalled, "2.1.0")],
        }),
        "config.updateAcpAgent": () => {
          codexInstalled = "2.1.0";
          return { installState: { status: "installed", version: "2.1.0" } };
        },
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
    expect((await readRows(center)).some(center.rowHasUpdates)).toBe(true);

    await center.runAllUpdates();
    await settle(center);

    const mini = (await readRows(center)).find((row) => row.machineId === "ws-mini")!;
    expect(mini.argos).toBeNull();
    expect(mini.agents).toEqual([]);
    expect(center.rowHasUpdates(mini)).toBe(false);
    // What the user just did stays on screen.
    expect(mini.run).toMatchObject({ state: "done" });
  });

  it("reloads the page after a browser-mode daemon update even when an agent update failed", async () => {
    vi.useFakeTimers();
    let serverVersion = "0.9.0";
    installBrowserBridge([], {
      browser: {
        "daemon.getUpdateStatus": () => daemonStatus(serverVersion, "0.9.1"),
        "config.refreshAcpRegistry": () => ({ agents: [agent("codex", "2.0.0", "2.1.0")] }),
        "config.updateAcpAgent": () => ({ installState: { status: "error", error: "boom" } }),
        "daemon.applyUpdate": () => {
          serverVersion = "0.9.1";
          return {
            updated: true,
            fromVersion: "0.9.0",
            toVersion: "0.9.1",
            webUpdated: true,
            restarting: true,
            restartHint: null,
          };
        },
      },
    });
    const center = await import("./updateCenter");
    await center.refreshUpdates();

    const run = center.runAllUpdates();
    await vi.advanceTimersByTimeAsync(3000);
    await run;

    const browser = (await readRows(center)).find((row) => row.machineId === "browser")!;
    expect(browser.run).toEqual({ state: "running", step: "Reloading." });
  });

  it("reports a refused or failed app restart instead of leaving the row running", async () => {
    upgradeState.updateInfo = { version: "0.9.1" };
    appUpdateState = "ready_to_install";
    installBridge([], {
      local: {
        "connection.describeEnvironment": () => ({ serverVersion: "0.9.0" }),
        "config.refreshAcpRegistry": () => ({ agents: [] }),
      },
    });
    const center = await import("./updateCenter");
    await center.refreshUpdates();

    restartToUpdate.mockResolvedValueOnce(false);
    await center.runAllUpdates();
    await settle(center);
    const refused = (await readRows(center))[0].run;
    expect(refused.state).toBe("error");
    expect(refused.state === "error" && refused.message).toContain("could not restart to finish the update");

    restartToUpdate.mockRejectedValueOnce(new Error("updater refused"));
    await center.runAllUpdates();
    await settle(center);
    expect((await readRows(center))[0].run).toEqual({
      state: "error",
      message: "The app could not restart: updater refused",
    });
  });
});

async function readRows(center: typeof import("./updateCenter")) {
  return center.getUpdateCenterState().rows;
}
