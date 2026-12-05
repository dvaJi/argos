import { ArgosError } from "./argos";
import type { ArgosClient } from "./argos";

export type AgentSummary = {
  id: string;
  name: string;
  type: "argos" | "acp";
  description: string | null;
  defaultModel: ModelRef | null;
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
  config?: { defaultModelPreset?: { providerId?: string; modelId?: string } | null } | null;
};

export const DEFAULT_AGENT_ID = "argos";

/** Enabled agents, the built-in Argos agent first. ACP agents that failed to install are hidden. */
export async function listAgents(client: ArgosClient): Promise<Array<AgentSummary>> {
  const { agents } = await client.route<{ agents: Array<RawAgent> }>("sessions.getAgents", {});
  return agents
    .filter((agent) => agent.enabled && agent.installState?.status !== "error")
    .map((agent): AgentSummary => {
      const preset = agent.config?.defaultModelPreset;
      return {
        id: agent.id,
        name: agent.name,
        type: (agent.type ?? agent.agentType) === "acp" ? "acp" : "argos",
        description: agent.description?.trim() || null,
        defaultModel:
          preset?.providerId && preset.modelId ? { providerId: preset.providerId, modelId: preset.modelId } : null,
      };
    })
    .sort((a, b) => Number(b.id === DEFAULT_AGENT_ID) - Number(a.id === DEFAULT_AGENT_ID));
}

/**
 * The model a new chat with this agent uses. ACP agents bring their own model; Argos agents use
 * their preset, then the server's preferred/default model, then the first enabled chat model.
 */
export async function resolveModel(client: ArgosClient, agent: AgentSummary | null): Promise<ModelRef> {
  if (agent?.type === "acp") {
    return { providerId: "acp", modelId: agent.id };
  }
  if (agent?.defaultModel) {
    return agent.defaultModel;
  }

  const config = await client.route<{ values: { preferredModel?: ModelRef; defaultModel?: ModelRef } }>(
    "config.getEntries",
    { keys: ["preferredModel", "defaultModel"] },
  );
  const configured = config.values.preferredModel ?? config.values.defaultModel;
  if (configured?.providerId && configured.modelId) {
    return configured;
  }

  const { providers } = await client.route<{ providers: Array<{ id: string; enable?: boolean }> }>(
    "providers.listSummaries",
    {},
  );
  for (const provider of providers.filter((candidate) => candidate.enable)) {
    const { models } = await client.route<{ models: Array<{ id: string; enabled?: boolean; type?: string }> }>(
      "models.listRuntime",
      { providerId: provider.id },
    );
    const model = models.find(
      (candidate) => candidate.enabled !== false && (!candidate.type || candidate.type === "chat"),
    );
    if (model) {
      return { providerId: provider.id, modelId: model.id };
    }
  }
  throw new ArgosError("no_model", "Your Argos server has no model set up yet. Add a provider in Argos settings.");
}
