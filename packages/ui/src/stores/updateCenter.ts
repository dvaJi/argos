import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { Store } from "@tanstack/store";
import { useSelector } from "@tanstack/react-store";
import type { DaemonUpdateStatus } from "@argos/shared-contracts";
import type { AcpRegistryAgent } from "@argos/shared/presenter";
import { isNewerVersion } from "@argos/shared/semver";
import { LOCAL_WORKSPACE_ID } from "@argos/shared/workspaceConfig";
import { BROWSER_MACHINE_ID, createUpdateClient } from "#api/UpdateClient";
import type { UpdateMachine } from "#api/UpdateClient";
import { getAgentsWithUpdates, getInstalledVersion, updateAgentsSequentially } from "#/lib/acpAgentUpdates";
import { desktopUpgrade } from "#/stores/upgrade";

/**
 * Update center: one row per machine (this app plus every saved remote) with
 * the Argos update for that machine and its outdated ACP agents, and a single
 * "update everything" run. Remote daemons and agents update first; the desktop
 * app restarts last because it takes this window down with it.
 */

const updateClient = createUpdateClient();

type ArgosTarget =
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

type AgentUpdate = { id: string; name: string; fromVersion: string | null; toVersion: string };

type RowRunState =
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
  agents: Array<AgentUpdate>;
  run: RowRunState;
};

type UpdateCenterState = {
  rows: Array<MachineUpdateRow>;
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

/**
 * Refresh the daemon's ACP registry and return the agents with an update, so
 * a release published since the daemon loaded its registry shows up here.
 * Daemons that predate the refresh route fall back to their loaded registry.
 */
async function loadAgentUpdates(machineId: string, force: boolean): Promise<Array<AgentUpdate>> {
  let agents: Array<AcpRegistryAgent>;
  try {
    agents = unsafeCoerce<Array<AcpRegistryAgent>>((await updateClient.refreshAcpRegistry(machineId, force)).agents);
  } catch (error) {
    if (!isUnknownRouteError(error)) {
      throw error;
    }
    agents = unsafeCoerce<Array<AcpRegistryAgent>>((await updateClient.listAcpRegistryAgents(machineId)).agents);
  }
  return getAgentsWithUpdates(agents).map((agent) => ({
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
    const { status } = await updateClient.getDaemonUpdateStatus(machineId, force);
    return daemonTarget(status);
  } catch (error) {
    if (!isUnknownRouteError(error)) {
      throw error;
    }
  }
  const [environment, latest] = await Promise.all([updateClient.describeEnvironment(machineId), latestRelease()]);
  if (!latest || !isNewerVersion(latest.version, environment.serverVersion)) {
    return null;
  }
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
  machine: UpdateMachine,
  force: boolean,
  latestRelease: () => Promise<LatestRelease>,
  previousRun: RowRunState,
): Promise<MachineUpdateRow> {
  const base = {
    machineId: machine.id,
    name: machine.name,
    isSelf: machine.isSelf,
    run: previousRun,
  };
  try {
    const isDesktopSelf = machine.isSelf && machine.id !== BROWSER_MACHINE_ID;
    const [argos, agents] = await Promise.all([
      isDesktopSelf
        ? updateClient.describeEnvironment(machine.id).then(
            (environment) => readAppTarget(environment.serverVersion),
            () => readAppTarget(null),
          )
        : loadDaemonTarget(machine.id, force, latestRelease),
      loadAgentUpdates(machine.id, force).catch(() => [] as Array<AgentUpdate>),
    ]);
    return { ...base, online: true, argos, agents };
  } catch {
    return { ...base, online: false, argos: null, agents: [] };
  }
}

/**
 * Ask the desktop updater to check for a new release. Skipped while it is
 * busy with an update it already has (a check would clobber that state).
 */
async function checkForAppUpdate(): Promise<void> {
  if (!updateClient.canTargetMachines()) {
    return;
  }
  const state = desktopUpgrade.getUpdateState();
  if (state === "downloading" || state === "ready_to_install") {
    return;
  }
  await desktopUpgrade.checkUpdate();
}

let refreshInFlight: Promise<void> | null = null;

/**
 * Re-check every machine. `force` bypasses the daemons' cached release and
 * registry checks, and asks the desktop updater to check for a new release.
 * Run results already on the rows are kept.
 */
export function refreshUpdates(options: { force?: boolean } = {}): Promise<void> {
  if (updateCenterStore.state.running) {
    return Promise.resolve();
  }
  if (refreshInFlight) {
    return refreshInFlight;
  }
  updateCenterStore.setState((prev) => ({ ...prev, checking: true }));
  refreshInFlight = (async () => {
    try {
      const force = Boolean(options.force);
      if (force) {
        await checkForAppUpdate();
      }
      let latest: Promise<LatestRelease> | null = null;
      // Only needed for legacy remotes; asked once per refresh, from this app's daemon.
      const latestRelease = () =>
        (latest ??= updateClient.getDaemonUpdateStatus(LOCAL_WORKSPACE_ID, force).then(
          ({ status }) => (status.latestVersion ? { version: status.latestVersion, url: status.releaseUrl } : null),
          () => null,
        ));
      const previousRuns = new Map(updateCenterStore.state.rows.map((row) => [row.machineId, row.run]));
      const rows = await Promise.all(
        updateClient
          .listMachines()
          .map((machine) => loadRow(machine, force, latestRelease, previousRuns.get(machine.id) ?? { state: "idle" })),
      );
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
    if (rows.length > 0 && !updateCenterStore.state.running) {
      void refreshUpdates();
    }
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
      const { status } = await updateClient.getDaemonUpdateStatus(machineId);
      if (status.currentVersion === version) {
        return true;
      }
    } catch {
      // still restarting
    }
    await sleep(2000);
  }
  return false;
}

async function updateAgents(row: MachineUpdateRow): Promise<Array<string>> {
  if (row.agents.length === 0) {
    return [];
  }
  setRunState(row.machineId, { state: "running", step: "Updating agents." });
  const outcomes = await updateAgentsSequentially(
    row.agents.map((agent) => ({ id: agent.id, name: agent.name }) as AcpRegistryAgent),
    async (agentId) => (await updateClient.updateAcpAgent(row.machineId, agentId)).installState,
    (agent) => setRunState(row.machineId, { state: "running", step: `Updating ${agent.name}.` }),
  );
  return outcomes.flatMap((outcome) => (outcome.ok ? [] : [`${outcome.agent.name}: ${outcome.error}`]));
}

const describeError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

type DaemonRunOutcome = {
  /** Note for the row once everything is applied (or null). */
  note: string | null;
  /** Per-agent failures. The daemon part still ran; these don't undo it. */
  failures: Array<string>;
  /** The daemon was updated and is back up on the new version. */
  restarted: boolean;
};

/** Agents first, then the daemon. */
async function updateDaemonMachine(row: MachineUpdateRow): Promise<DaemonRunOutcome> {
  const failures = await updateAgents(row);
  const argos = row.argos;
  const outcome: DaemonRunOutcome = { note: null, failures, restarted: false };
  if (argos?.kind === "daemon" && argos.hasUpdate && argos.canSelfUpdate) {
    setRunState(row.machineId, { state: "running", step: `Updating Argos to v${argos.latestVersion}.` });
    const result = await updateClient.applyDaemonUpdate(row.machineId);
    if (result.restarting) {
      setRunState(row.machineId, { state: "running", step: "Restarting." });
      outcome.restarted = await waitForDaemonVersion(row.machineId, result.toVersion);
      if (!outcome.restarted) {
        outcome.note = `Updated to v${result.toVersion}; still waiting for the daemon to come back.`;
      }
    } else if (result.restartHint) {
      outcome.note = result.restartHint;
    }
  }
  return outcome;
}

/** Wait until the desktop updater has the update downloaded. */
async function ensureAppDownloaded(machineId: string): Promise<void> {
  if (desktopUpgrade.getUpdateState() === "ready_to_install") {
    return;
  }
  if (desktopUpgrade.getUpdateState() === "available") {
    const started = await desktopUpgrade.startDownload();
    if (!started) {
      throw new Error("Could not start the app update download.");
    }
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
          step: percent ? `Downloading app update. ${Math.round(percent)}%` : "Downloading app update.",
        });
      }
    };
    const { unsubscribe } = desktopUpgrade.store.subscribe(check);
    check();
  });
}

/** Restart the desktop app into the update; resolves false when it did not restart. */
async function restartApp(machineId: string): Promise<boolean> {
  setRunState(machineId, { state: "running", step: "Restarting app." });
  try {
    if (await desktopUpgrade.restartToUpdate()) {
      return true;
    }
    setRunState(machineId, {
      state: "error",
      message: "The app could not restart to finish the update. Restart it yourself.",
    });
  } catch (error) {
    setRunState(machineId, { state: "error", message: `The app could not restart: ${describeError(error)}` });
  }
  return false;
}

/**
 * Update everything that can be updated. Remote machines run in parallel; the
 * desktop app downloads meanwhile and restarts only after everything else.
 */
export async function runAllUpdates(): Promise<void> {
  if (updateCenterStore.state.running) {
    return;
  }
  const rows = updateCenterStore.state.rows.filter(rowIsActionable);
  if (rows.length === 0) {
    return;
  }
  updateCenterStore.setState((prev) => ({ ...prev, running: true }));

  const appRow = rows.find((row) => row.argos?.kind === "app");
  // Machines whose daemon was updated and came back (independent of agent failures).
  const restartedDaemons = new Set<string>();
  let appRestarting = false;
  try {
    const tasks = rows.map(async (row) => {
      setRunState(row.machineId, { state: "running", step: "Starting." });
      try {
        if (row === appRow) {
          const failures = await updateAgents(row);
          await ensureAppDownloaded(row.machineId);
          if (failures.length > 0) {
            throw new Error(failures.join("\n"));
          }
          setRunState(row.machineId, { state: "running", step: "Ready to restart" });
          return;
        }
        const outcome = await updateDaemonMachine(row);
        if (outcome.restarted) {
          restartedDaemons.add(row.machineId);
        }
        // Agent failures stay visible, but they don't undo a daemon update.
        setRunState(
          row.machineId,
          outcome.failures.length > 0
            ? { state: "error", message: [outcome.note, ...outcome.failures].filter(Boolean).join("\n") }
            : { state: "done", message: outcome.note },
        );
      } catch (error) {
        setRunState(row.machineId, { state: "error", message: describeError(error) });
      }
    });
    await Promise.all(tasks);

    // In browser mode the page was served by the daemon that just updated its
    // web UI; reload so it runs the matching client.
    const browserRow = rows.find((row) => row.machineId === BROWSER_MACHINE_ID);
    const browserDaemon = browserRow?.argos?.kind === "daemon" ? browserRow.argos : null;
    if (browserDaemon?.canSelfUpdate && browserDaemon.supervised && restartedDaemons.has(BROWSER_MACHINE_ID)) {
      setRunState(BROWSER_MACHINE_ID, { state: "running", step: "Reloading." });
      setTimeout(() => window.location.reload(), 1500);
    }

    const appState = updateCenterStore.state.rows.find((row) => row.machineId === appRow?.machineId)?.run;
    if (appRow && appState?.state === "running" && desktopUpgrade.getUpdateState() === "ready_to_install") {
      appRestarting = await restartApp(appRow.machineId);
    }
  } finally {
    updateCenterStore.setState((prev) => ({ ...prev, running: false }));
  }

  // The rows still advertise what was just installed; re-check so the dialog
  // and the AppBar pill stop offering it (run results are kept).
  if (!appRestarting) {
    void refreshUpdates();
  }
}

/** Clear finished/failed run states and re-check (dialog closed or reopened). */
export function resetRunStates(): void {
  if (updateCenterStore.state.running) {
    return;
  }
  updateCenterStore.setState((prev) => ({
    ...prev,
    rows: prev.rows.map((row) => ({ ...row, run: { state: "idle" } })),
  }));
}

export const getUpdateCenterState = (): UpdateCenterState => updateCenterStore.state;

export function useUpdateCenter() {
  return useSelector(updateCenterStore);
}
