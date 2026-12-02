import { Store } from "@tanstack/store";
import { useSelector } from "@tanstack/react-store";
import type { ArgosRouteInput, ArgosRouteName, ArgosRouteOutput } from "@argos/shared-contracts/routes";
import type { DaemonUpdateStatus } from "@argos/shared-contracts";
import type { AcpRegistryAgent } from "@argos/shared/presenter";
import { isNewerVersion } from "@argos/shared/semver";
import { LOCAL_WORKSPACE_ID, readWorkspaceConfig, type WorkspaceEntry } from "@argos/shared/workspaceConfig";
import { getArgosBridge } from "#api/core";
import { isBrowserMode } from "#api/runtimeKind";
import { getAgentsWithUpdates, getInstalledVersion, updateAgentsSequentially } from "#/lib/acpAgentUpdates";
import { desktopUpgrade } from "#/stores/upgrade";

/**
 * Update center: one row per machine (this app plus every saved remote) with
 * the Argos update for that machine and its outdated ACP agents, and a single
 * "update everything" run. Remote daemons and agents update first; the desktop
 * app restarts last because it takes this window down with it.
 */

export type ArgosTarget =
  /** The desktop app (its bundled daemon updates with it). */
  | {
      kind: "app";
      currentVersion: string | null;
      latestVersion: string | null;
      hasUpdate: boolean;
      /** Download state of the desktop updater. */
      phase: "available" | "downloading" | "ready";
      progressPercent: number | null;
    }
  /** A standalone daemon (remote machine, or the server in browser mode). */
  | {
      kind: "daemon";
      currentVersion: string;
      latestVersion: string | null;
      hasUpdate: boolean;
      canSelfUpdate: boolean;
      supervised: boolean;
      releaseUrl: string | null;
      /** The daemon predates the update routes; it needs one manual `argos-daemon update`. */
      legacy?: boolean;
    };

export type AgentUpdate = { id: string; name: string; fromVersion: string | null; toVersion: string };

export type RowRunState =
  | { state: "idle" }
  | { state: "running"; step: string }
  | { state: "done"; message: string | null }
  | { state: "error"; message: string };

export type MachineUpdateRow = {
  machineId: string;
  name: string;
  /** This app's own machine (desktop) or the connected server (browser). */
  isSelf: boolean;
  online: boolean;
  argos: ArgosTarget | null;
  agents: AgentUpdate[];
  run: RowRunState;
};

type UpdateCenterState = {
  rows: MachineUpdateRow[];
  checking: boolean;
  running: boolean;
  lastCheckedAt: number | null;
};

const updateCenterStore = new Store<UpdateCenterState>({
  rows: [],
  checking: false,
  running: false,
  lastCheckedAt: null,
});

/** Browser mode talks to one daemon only; it has no machine list. */
const BROWSER_MACHINE_ID = "browser";

async function invokeOn<T extends ArgosRouteName>(
  machineId: string,
  routeName: T,
  input: ArgosRouteInput<T>,
): Promise<ArgosRouteOutput<T>> {
  const bridge = getArgosBridge();
  if (machineId === BROWSER_MACHINE_ID || !bridge.workspace?.invokeOn) {
    return bridge.invoke(routeName, input);
  }
  return bridge.workspace.invokeOn(machineId, routeName, input);
}

const listMachines = (): Array<Pick<WorkspaceEntry, "id" | "name"> & { isSelf: boolean }> => {
  if (isBrowserMode() || !getArgosBridge().workspace?.invokeOn) {
    return [{ id: BROWSER_MACHINE_ID, name: "This server", isSelf: true }];
  }
  return readWorkspaceConfig().workspaces.map((workspace) => ({
    id: workspace.id,
    name: workspace.id === LOCAL_WORKSPACE_ID ? "This computer" : workspace.name,
    isSelf: workspace.id === LOCAL_WORKSPACE_ID,
  }));
};

async function loadAgentUpdates(machineId: string): Promise<AgentUpdate[]> {
  const { agents } = await invokeOn(machineId, "config.listAcpRegistryAgents", {});
  return getAgentsWithUpdates(agents as unknown as AcpRegistryAgent[]).map((agent) => ({
    id: agent.id,
    name: agent.name,
    fromVersion: getInstalledVersion(agent),
    toVersion: agent.version,
  }));
}

function readAppTarget(currentVersion: string | null): ArgosTarget | null {
  const { updateInfo, updateProgress } = desktopUpgrade.store.state;
  const state = desktopUpgrade.getUpdateState();
  if (!updateInfo || (state !== "available" && state !== "downloading" && state !== "ready_to_install")) {
    return null;
  }
  return {
    kind: "app",
    currentVersion,
    latestVersion: updateInfo.version,
    hasUpdate: true,
    phase: state === "ready_to_install" ? "ready" : state,
    progressPercent: updateProgress ? Math.round(updateProgress.percent) : null,
  };
}

const daemonTarget = (status: DaemonUpdateStatus): ArgosTarget | null =>
  status.hasUpdate
    ? {
        kind: "daemon",
        currentVersion: status.currentVersion,
        latestVersion: status.latestVersion,
        hasUpdate: true,
        canSelfUpdate: status.canSelfUpdate,
        supervised: status.supervised,
        releaseUrl: status.releaseUrl,
      }
    : null;

const isUnknownRouteError = (error: unknown): boolean =>
  error instanceof Error && error.message.includes("Unknown route");

type LatestRelease = { version: string; url: string | null } | null;

/**
 * Daemons released before `daemon.getUpdateStatus` reject it as an unknown
 * route. Compare their reported version with the latest release instead (as
 * seen by this app's own daemon), and flag them for a one-time manual update.
 */
async function loadDaemonTarget(
  machineId: string,
  force: boolean,
  latestRelease: () => Promise<LatestRelease>,
): Promise<ArgosTarget | null> {
  try {
    const { status } = await invokeOn(machineId, "daemon.getUpdateStatus", { force });
    return daemonTarget(status);
  } catch (error) {
    if (!isUnknownRouteError(error)) throw error;
  }
  const environment = await invokeOn(machineId, "connection.describeEnvironment", {
    protocolVersion: 1,
    runtimeKind: "electron",
  });
  const latest = await latestRelease();
  if (!latest || !isNewerVersion(latest.version, environment.serverVersion)) return null;
  return {
    kind: "daemon",
    currentVersion: environment.serverVersion,
    latestVersion: latest.version,
    hasUpdate: true,
    canSelfUpdate: false,
    supervised: false,
    releaseUrl: latest.url,
    legacy: true,
  };
}

async function loadRow(
  machine: Pick<WorkspaceEntry, "id" | "name"> & { isSelf: boolean },
  force: boolean,
  latestRelease: () => Promise<LatestRelease>,
): Promise<MachineUpdateRow> {
  const base = { machineId: machine.id, name: machine.name, isSelf: machine.isSelf, run: { state: "idle" } as const };
  try {
    const isDesktopSelf = machine.isSelf && machine.id !== BROWSER_MACHINE_ID;
    const [argos, agents] = await Promise.all([
      isDesktopSelf
        ? invokeOn(machine.id, "connection.describeEnvironment", { protocolVersion: 1, runtimeKind: "electron" }).then(
            (environment) => readAppTarget(environment.serverVersion),
            () => readAppTarget(null),
          )
        : loadDaemonTarget(machine.id, force, latestRelease),
      loadAgentUpdates(machine.id).catch(() => [] as AgentUpdate[]),
    ]);
    return { ...base, online: true, argos, agents };
  } catch {
    return { ...base, online: false, argos: null, agents: [] };
  }
}

let refreshInFlight: Promise<void> | null = null;

/** Re-check every machine. `force` bypasses the daemons' cached release check. */
export function refreshUpdates(options: { force?: boolean } = {}): Promise<void> {
  if (updateCenterStore.state.running) return Promise.resolve();
  if (refreshInFlight) return refreshInFlight;
  updateCenterStore.setState((prev) => ({ ...prev, checking: true }));
  refreshInFlight = (async () => {
    try {
      const force = Boolean(options.force);
      let latest: Promise<LatestRelease> | null = null;
      // Only needed for legacy remotes; asked once per refresh, from this app's daemon.
      const latestRelease = () =>
        (latest ??= invokeOn(LOCAL_WORKSPACE_ID, "daemon.getUpdateStatus", { force }).then(
          ({ status }) => (status.latestVersion ? { version: status.latestVersion, url: status.releaseUrl } : null),
          () => null,
        ));
      const rows = await Promise.all(listMachines().map((machine) => loadRow(machine, force, latestRelease)));
      updateCenterStore.setState((prev) => ({ ...prev, rows, lastCheckedAt: Date.now() }));
    } finally {
      updateCenterStore.setState((prev) => ({ ...prev, checking: false }));
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

// Keep the desktop row in sync with the app updater (download progress, ready).
desktopUpgrade.store.subscribe(() => {
  const { rows } = updateCenterStore.state;
  const self = rows.find((row) => row.isSelf && row.machineId !== BROWSER_MACHINE_ID);
  if (!self) {
    if (rows.length > 0 && !updateCenterStore.state.running) void refreshUpdates();
    return;
  }
  const currentVersion = self.argos?.kind === "app" ? self.argos.currentVersion : null;
  const argos = readAppTarget(currentVersion);
  updateCenterStore.setState((prev) => ({
    ...prev,
    rows: prev.rows.map((row) => (row.machineId === self.machineId ? { ...row, argos } : row)),
  }));
});

export const rowHasUpdates = (row: MachineUpdateRow): boolean =>
  row.online && (Boolean(row.argos?.hasUpdate) || row.agents.length > 0);

/** True when "Update" can change something on this row (manual-only daemons can't). */
export const rowIsActionable = (row: MachineUpdateRow): boolean =>
  rowHasUpdates(row) && (row.agents.length > 0 || row.argos?.kind === "app" || Boolean(row.argos?.canSelfUpdate));

const setRunState = (machineId: string, run: RowRunState) => {
  updateCenterStore.setState((prev) => ({
    ...prev,
    rows: prev.rows.map((row) => (row.machineId === machineId ? { ...row, run } : row)),
  }));
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** After a supervised restart, wait for the daemon to come back on the new version. */
async function waitForDaemonVersion(machineId: string, version: string, timeoutMs = 90_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  await sleep(3000);
  while (Date.now() < deadline) {
    try {
      const { status } = await invokeOn(machineId, "daemon.getUpdateStatus", {});
      if (status.currentVersion === version) return true;
    } catch {
      // still restarting
    }
    await sleep(2000);
  }
  return false;
}

async function updateAgents(row: MachineUpdateRow): Promise<string[]> {
  if (row.agents.length === 0) return [];
  setRunState(row.machineId, { state: "running", step: "Updating agents…" });
  const outcomes = await updateAgentsSequentially(
    row.agents.map((agent) => ({ id: agent.id, name: agent.name }) as AcpRegistryAgent),
    async (agentId) => (await invokeOn(row.machineId, "config.updateAcpAgent", { agentId })).installState,
    (agent) => setRunState(row.machineId, { state: "running", step: `Updating ${agent.name}…` }),
  );
  return outcomes.flatMap((outcome) => (outcome.ok ? [] : [`${outcome.agent.name}: ${outcome.error}`]));
}

/** Agents first, then the daemon; returns a note for the row (or throws). */
async function updateDaemonMachine(row: MachineUpdateRow): Promise<string | null> {
  const failures = await updateAgents(row);
  const argos = row.argos;
  let note: string | null = null;
  if (argos?.kind === "daemon" && argos.hasUpdate && argos.canSelfUpdate) {
    setRunState(row.machineId, { state: "running", step: `Updating Argos to v${argos.latestVersion}…` });
    const result = await invokeOn(row.machineId, "daemon.applyUpdate", {});
    if (result.restarting) {
      setRunState(row.machineId, { state: "running", step: "Restarting…" });
      const back = await waitForDaemonVersion(row.machineId, result.toVersion);
      if (!back) note = `Updated to v${result.toVersion}; still waiting for the daemon to come back.`;
    } else if (result.restartHint) {
      note = result.restartHint;
    }
  }
  if (failures.length > 0) throw new Error(failures.join("\n"));
  return note;
}

/** Wait until the desktop updater has the update downloaded. */
async function ensureAppDownloaded(machineId: string): Promise<void> {
  if (desktopUpgrade.getUpdateState() === "ready_to_install") return;
  if (desktopUpgrade.getUpdateState() === "available") {
    const started = await desktopUpgrade.startDownload();
    if (!started) throw new Error("Could not start the app update download.");
  }
  await new Promise<void>((resolve, reject) => {
    const check = () => {
      const state = desktopUpgrade.getUpdateState();
      const percent = desktopUpgrade.store.state.updateProgress?.percent;
      if (state === "ready_to_install") {
        unsubscribe();
        resolve();
      } else if (state === "error" || state === "idle") {
        unsubscribe();
        reject(new Error(desktopUpgrade.store.state.updateError ?? "The app update download failed."));
      } else {
        setRunState(machineId, {
          state: "running",
          step: percent ? `Downloading app update… ${Math.round(percent)}%` : "Downloading app update…",
        });
      }
    };
    const { unsubscribe } = desktopUpgrade.store.subscribe(check);
    check();
  });
}

/**
 * Update everything that can be updated. Remote machines run in parallel; the
 * desktop app downloads meanwhile and restarts only after everything else.
 */
export async function runAllUpdates(): Promise<void> {
  if (updateCenterStore.state.running) return;
  const rows = updateCenterStore.state.rows.filter(rowIsActionable);
  if (rows.length === 0) return;
  updateCenterStore.setState((prev) => ({ ...prev, running: true }));

  const appRow = rows.find((row) => row.argos?.kind === "app");
  try {
    const tasks = rows.map(async (row) => {
      setRunState(row.machineId, { state: "running", step: "Starting…" });
      try {
        if (row === appRow) {
          const failures = await updateAgents(row);
          await ensureAppDownloaded(row.machineId);
          if (failures.length > 0) throw new Error(failures.join("\n"));
          setRunState(row.machineId, { state: "running", step: "Ready to restart" });
          return;
        }
        const note = await updateDaemonMachine(row);
        setRunState(row.machineId, { state: "done", message: note });
      } catch (error) {
        setRunState(row.machineId, { state: "error", message: error instanceof Error ? error.message : String(error) });
      }
    });
    await Promise.all(tasks);

    // In browser mode the page was served by the daemon that just updated its
    // web UI; reload so it runs the matching client.
    const browserRun = updateCenterStore.state.rows.find((row) => row.machineId === BROWSER_MACHINE_ID)?.run;
    const browserRow = rows.find((row) => row.machineId === BROWSER_MACHINE_ID);
    const browserDaemon = browserRow?.argos?.kind === "daemon" ? browserRow.argos : null;
    if (
      browserDaemon?.canSelfUpdate &&
      browserDaemon.supervised &&
      browserRun?.state === "done" &&
      !browserRun.message
    ) {
      setRunState(BROWSER_MACHINE_ID, { state: "running", step: "Reloading…" });
      setTimeout(() => window.location.reload(), 1500);
    }

    const appState = appRow && updateCenterStore.state.rows.find((row) => row.machineId === appRow.machineId)?.run;
    if (appRow && appState?.state === "running" && desktopUpgrade.getUpdateState() === "ready_to_install") {
      setRunState(appRow.machineId, { state: "running", step: "Restarting app…" });
      await desktopUpgrade.restartToUpdate();
    }
  } finally {
    updateCenterStore.setState((prev) => ({ ...prev, running: false }));
  }
}

/** Clear finished/failed run states and re-check (dialog closed or reopened). */
export function resetRunStates(): void {
  if (updateCenterStore.state.running) return;
  updateCenterStore.setState((prev) => ({
    ...prev,
    rows: prev.rows.map((row) => ({ ...row, run: { state: "idle" } })),
  }));
}

export const getUpdateCenterState = (): UpdateCenterState => updateCenterStore.state;

export function useUpdateCenter() {
  return useSelector(updateCenterStore);
}
