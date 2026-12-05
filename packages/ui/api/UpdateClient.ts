import type { ArgosRouteInput, ArgosRouteName, ArgosRouteOutput } from "@argos/shared-contracts/routes";
import {
  configListAcpRegistryAgentsRoute,
  configRefreshAcpRegistryRoute,
  configUpdateAcpAgentRoute,
  connectionDescribeEnvironmentRoute,
  daemonApplyUpdateRoute,
  daemonGetUpdateStatusRoute,
} from "@argos/shared-contracts/routes";
import { LOCAL_WORKSPACE_ID, readWorkspaceConfig } from "@argos/shared/workspaceConfig";
import type { WorkspaceEntry } from "@argos/shared/workspaceConfig";
import { getArgosBridge } from "./core";
import { isBrowserMode } from "./runtimeKind";

/**
 * Routes behind the update center. Besides the app's own machine they can be
 * aimed at a saved remote, so every call takes a machine id and goes through
 * the preload's machine allowlist (`bridge.workspace.invokeOn`).
 */

/** Browser mode talks to one daemon only; it has no machine list. */
export const BROWSER_MACHINE_ID = "browser";

export type UpdateMachine = Pick<WorkspaceEntry, "id" | "name"> & { isSelf: boolean };

export function createUpdateClient() {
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

  /** False in browser mode and whenever the bridge cannot target a machine. */
  const canTargetMachines = (): boolean => !isBrowserMode() && Boolean(getArgosBridge().workspace?.invokeOn);

  /** Every machine the update center shows a row for. */
  const listMachines = (): Array<UpdateMachine> => {
    if (!canTargetMachines()) {
      return [{ id: BROWSER_MACHINE_ID, name: "This server", isSelf: true }];
    }
    return readWorkspaceConfig().workspaces.map((workspace) => ({
      id: workspace.id,
      name: workspace.id === LOCAL_WORKSPACE_ID ? "This computer" : workspace.name,
      isSelf: workspace.id === LOCAL_WORKSPACE_ID,
    }));
  };

  return {
    canTargetMachines,
    listMachines,
    getDaemonUpdateStatus: (machineId: string, force = false) =>
      invokeOn(machineId, daemonGetUpdateStatusRoute.name, { force }),
    applyDaemonUpdate: (machineId: string) => invokeOn(machineId, daemonApplyUpdateRoute.name, {}),
    describeEnvironment: (machineId: string) =>
      invokeOn(machineId, connectionDescribeEnvironmentRoute.name, { protocolVersion: 1, runtimeKind: "electron" }),
    refreshAcpRegistry: (machineId: string, force = false) =>
      invokeOn(machineId, configRefreshAcpRegistryRoute.name, { force }),
    listAcpRegistryAgents: (machineId: string) => invokeOn(machineId, configListAcpRegistryAgentsRoute.name, {}),
    updateAcpAgent: (machineId: string, agentId: string) =>
      invokeOn(machineId, configUpdateAcpAgentRoute.name, { agentId }),
  };
}
