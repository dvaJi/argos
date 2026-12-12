import type { ArgosClient } from "./argos";

export type AgentSummary = {
  id: string;
  name: string;
  type: "argos" | "acp";
  description: string | null;
};

export type ModelRef = { providerId: string; modelId: string };

type RawAgent = {
  id: string;
  name: string;
  type?: string;
  agentType?: string;
  enabled: boolean;
  description?: string;
  installState?: { status?: string } | null;
};

export const DEFAULT_AGENT_ID = "argos";

/** Enabled agents, the built-in Argos agent first. ACP agents that failed to install are hidden. */
export async function listAgents(client: ArgosClient): Promise<Array<AgentSummary>> {
  const { agents } = await client.route<{ agents: Array<RawAgent> }>("sessions.getAgents", {});
  return agents
    .filter((agent) => agent.enabled && agent.installState?.status !== "error")
    .map((agent): AgentSummary => ({
      id: agent.id,
      name: agent.name,
      type: (agent.type ?? agent.agentType) === "acp" ? "acp" : "argos",
      description: agent.description?.trim() || null,
    }))
    .sort((a, b) => Number(b.id === DEFAULT_AGENT_ID) - Number(a.id === DEFAULT_AGENT_ID));
}
