// Argos agents and ACP agents (Claude Code, Codex, …) set up on the server.
import { DEFAULT_AGENT_ID } from "../agents";
import type { RouteClient } from "./shared";
import { INSTALL_MS, SLOW_MS, splitCommand } from "./shared";

// Argos agents.

type ModelPick = { providerId: string; modelId: string };
type RawArgosAgent = {
  id: string;
  name: string;
  type?: string;
  agentType?: string;
  enabled: boolean;
  protected?: boolean;
  description?: string;
  config?: {
    systemPrompt?: string;
    defaultModelPreset?: ModelPick | null;
    enabledMcpServerIds?: Array<string> | null;
  } | null;
};

export type ArgosAgent = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  /** Built in: always on, and can't be deleted. */
  builtIn: boolean;
  systemPrompt: string;
  model: ModelPick | null;
  /** The MCP servers it can use; null for all of them. */
  mcpServers: Array<string> | null;
};

export function toArgosAgent(raw: RawArgosAgent): ArgosAgent {
  const preset = raw.config?.defaultModelPreset;
  return {
    id: raw.id,
    name: raw.name,
    description: raw.description ?? "",
    enabled: raw.enabled,
    builtIn: raw.protected === true,
    systemPrompt: raw.config?.systemPrompt ?? "",
    model: preset ? { providerId: preset.providerId, modelId: preset.modelId } : null,
    mcpServers: raw.config?.enabledMcpServerIds ?? null,
  };
}

export async function listArgosAgents(client: RouteClient): Promise<Array<ArgosAgent>> {
  const { agents } = await client.route<{ agents: Array<RawArgosAgent> }>("config.listAgents", { agentType: "argos" });
  return agents
    .filter((agent) => (agent.type ?? agent.agentType) !== "acp")
    .map(toArgosAgent)
    .sort((a, b) => Number(b.id === DEFAULT_AGENT_ID) - Number(a.id === DEFAULT_AGENT_ID));
}

export type ArgosAgentPatch = {
  name?: string;
  description?: string;
  enabled?: boolean;
  /** Only these fields change; the rest of the agent's setup stays. */
  config?: {
    systemPrompt?: string;
    defaultModelPreset?: ModelPick | null;
    enabledMcpServerIds?: Array<string> | null;
  };
};

export async function updateArgosAgent(client: RouteClient, agentId: string, updates: ArgosAgentPatch): Promise<void> {
  const { agent } = await client.route<{ agent: unknown }>("config.updateArgosAgent", { agentId, updates });
  if (!agent) {
    throw new Error("That agent no longer exists.");
  }
}

export async function createArgosAgent(client: RouteClient, name: string, description: string): Promise<ArgosAgent> {
  const { agent } = await client.route<{ agent: RawArgosAgent }>("config.createArgosAgent", {
    name: name.trim(),
    ...(description.trim() && { description: description.trim() }),
  });
  return toArgosAgent(agent);
}

/** The list after switching one server, starting from "all" when there is no list yet. */
export function toggleAgentServer(
  selected: Array<string> | null,
  all: Array<string>,
  name: string,
): Array<string> | null {
  const current = selected ?? all;
  const next = current.includes(name) ? current.filter((entry) => entry !== name) : [...current, name];
  // Everything on means "all", so servers added later are included too (like the desktop).
  return all.every((entry) => next.includes(entry)) ? null : next;
}

/** Chats that use an agent. They have to go somewhere before the agent can be removed. */
export type AgentChats = {
  total: number;
  /** Without empty drafts, which are dropped rather than moved. */
  used: number;
};

export async function countAgentChats(client: RouteClient, agentId: string): Promise<AgentChats> {
  const { impact } = await client.route<{ impact: { totalSessions: number; emptyDrafts: number } }>(
    "sessions.getAgentTransferImpact",
    { agentId },
  );
  return { total: impact.totalSessions, used: impact.totalSessions - impact.emptyDrafts };
}

/** What happens to an agent's chats when it is removed. */
export type ChatsPlan = { kind: "none" } | { kind: "delete" } | { kind: "move"; toAgentId: string };

async function settleChats(client: RouteClient, agentId: string, plan: ChatsPlan): Promise<void> {
  if (plan.kind === "move") {
    await client.route("sessions.moveAgentSessions", { fromAgentId: agentId, toAgentId: plan.toAgentId }, INSTALL_MS);
  } else if (plan.kind === "delete") {
    await client.route("sessions.deleteAgentSessions", { agentId }, INSTALL_MS);
  }
}

export async function deleteArgosAgent(client: RouteClient, agentId: string, plan: ChatsPlan): Promise<void> {
  await settleChats(client, agentId, plan);
  const { removed } = await client.route<{ removed: boolean }>("config.deleteArgosAgent", { agentId });
  if (!removed) {
    throw new Error("The agent wasn't deleted. It may still have chats.");
  }
}

// ACP agents.

type InstallState = {
  status: "not_installed" | "installing" | "installed" | "error";
  version?: string | null;
  error?: string | null;
};
type RawRegistryAgent = {
  id: string;
  name: string;
  version: string;
  description?: string;
  enabled?: boolean;
  installState?: InstallState | null;
};
type RawManualAgent = { id: string; name: string; command: string; enabled?: boolean };

export type AcpAgent = {
  id: string;
  name: string;
  detail: string;
  enabled: boolean;
  /** Added by hand with a command, instead of coming from the registry. */
  manual: boolean;
  status: InstallState["status"];
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  error: string | null;
};
export type AcpState = { enabled: boolean; agents: Array<AcpAgent> };

export function toAcpAgents(registry: Array<RawRegistryAgent>, manual: Array<RawManualAgent>): Array<AcpAgent> {
  const own = manual.map((agent): AcpAgent => ({
    id: agent.id,
    name: agent.name,
    // Not its arguments: they can hold secrets.
    detail: agent.command,
    enabled: agent.enabled !== false,
    manual: true,
    status: "installed",
    installedVersion: null,
    latestVersion: null,
    updateAvailable: false,
    error: null,
  }));
  const listed = registry.map((agent): AcpAgent => {
    const status = agent.installState?.status ?? "not_installed";
    const installedVersion = status === "installed" ? (agent.installState?.version ?? null) : null;
    return {
      id: agent.id,
      name: agent.name,
      detail: agent.description?.trim() ?? "",
      enabled: agent.enabled === true,
      manual: false,
      status,
      installedVersion,
      latestVersion: agent.version,
      updateAvailable: installedVersion !== null && installedVersion !== agent.version,
      error: agent.installState?.error ?? null,
    };
  });
  return [...own, ...listed].sort((a, b) => a.name.localeCompare(b.name));
}

export function describeAcpAgent(agent: AcpAgent): string {
  if (agent.manual) {
    return agent.detail;
  }
  if (agent.status === "error") {
    return `Install failed: ${agent.error ?? "unknown error"}`;
  }
  if (agent.status === "installing") {
    return "Installing…";
  }
  if (agent.status !== "installed") {
    return agent.detail;
  }
  const version = agent.installedVersion ? `v${agent.installedVersion}` : "Installed";
  return agent.updateAvailable ? `${version} · v${agent.latestVersion} is available` : version;
}

export async function fetchAcp(client: RouteClient): Promise<AcpState> {
  const [{ enabled }, registry, manual] = await Promise.all([
    client.route<{ enabled: boolean }>("config.getAcpState", {}),
    // The first list can wait for the registry download.
    client.route<{ agents: Array<RawRegistryAgent> }>("config.listAcpRegistryAgents", {}, SLOW_MS),
    client.route<{ agents: Array<RawManualAgent> }>("config.listManualAcpAgents", {}),
  ]);
  return { enabled, agents: toAcpAgents(registry.agents, manual.agents) };
}

export async function setAcpEnabled(client: RouteClient, enabled: boolean): Promise<void> {
  await client.route("config.setAcpEnabled", { enabled });
}

export async function setAcpAgentEnabled(client: RouteClient, agent: AcpAgent, enabled: boolean): Promise<void> {
  await (agent.manual
    ? client.route("config.updateManualAcpAgent", { agentId: agent.id, updates: { enabled } })
    : client.route("config.setAcpAgentEnabled", { agentId: agent.id, enabled }));
}

async function runInstall(client: RouteClient, route: string, agentId: string): Promise<void> {
  const { installState } = await client.route<{ installState: InstallState | null }>(route, { agentId }, INSTALL_MS);
  // A failed install answers normally, with the reason in its state.
  if (installState?.status !== "installed") {
    throw new Error(installState?.error || "It wasn't installed.");
  }
}

/** Installs the agent and switches it on. */
export async function installAcpAgent(client: RouteClient, agentId: string): Promise<void> {
  await runInstall(client, "config.ensureAcpAgentInstalled", agentId);
  await client.route("config.setAcpAgentEnabled", { agentId, enabled: true });
}
export const updateAcpAgent = (client: RouteClient, agentId: string) =>
  runInstall(client, "config.updateAcpAgent", agentId);
export const repairAcpAgent = (client: RouteClient, agentId: string) =>
  runInstall(client, "config.repairAcpAgent", agentId);

export async function addManualAcpAgent(client: RouteClient, name: string, commandLine: string): Promise<void> {
  const [command, ...args] = splitCommand(commandLine);
  if (!name.trim() || !command) {
    throw new Error("Type a name and the command that starts the agent.");
  }
  await client.route("config.addManualAcpAgent", { name: name.trim(), command, args, env: {}, enabled: true });
}

export async function removeAcpAgent(client: RouteClient, agent: AcpAgent, plan: ChatsPlan): Promise<void> {
  await settleChats(client, agent.id, plan);
  await (agent.manual
    ? client.route("config.removeManualAcpAgent", { agentId: agent.id })
    : client.route("config.uninstallAcpRegistryAgent", { agentId: agent.id }, INSTALL_MS));
}
