export interface AgentModelConfig {
  getAgentType(agentId: string): Promise<"argos" | "acp" | null>;
  resolveArgosAgentConfig(agentId: string): Promise<
    | {
        defaultModelPreset?: { providerId?: string; modelId?: string } | null;
        permissionMode?: "default" | "full_access" | null;
      }
    | null
    | undefined
  >;
  getDefaultModel(): { providerId?: string; modelId?: string } | undefined;
}

export const RESTRICTED_ACP_ERROR =
  "This run is restricted to read-only tools, which Argos cannot enforce on ACP agents. Use an Argos agent, or owner trust if you control the source.";

export interface AgentModel {
  providerId: string;
  modelId: string;
  permissionMode: "default" | "full_access";
}

/**
 * The provider and model a session created without a composer (orchestrator,
 * triggers) runs on. Session creation stores what it is given, and a session
 * without a provider cannot start a turn, so this throws instead of guessing.
 */
export async function resolveAgentModel(config: AgentModelConfig, agentId: string): Promise<AgentModel> {
  const agentType = await config.getAgentType(agentId);
  if (agentType === "acp") {
    return { providerId: "acp", modelId: agentId, permissionMode: "default" as const };
  }
  if (agentType !== "argos") {
    throw new Error(`Agent not found: ${agentId}`);
  }
  const agent = await config.resolveArgosAgentConfig(agentId);
  const fallback = config.getDefaultModel();
  const providerId = agent?.defaultModelPreset?.providerId?.trim() || fallback?.providerId?.trim() || "";
  const modelId = agent?.defaultModelPreset?.modelId?.trim() || fallback?.modelId?.trim() || "";
  if (!providerId || !modelId) {
    throw new Error(`Agent ${agentId} has no default model; set one in its settings first.`);
  }
  return {
    providerId,
    modelId,
    permissionMode: agent?.permissionMode === "full_access" ? "full_access" : "default",
  };
}
