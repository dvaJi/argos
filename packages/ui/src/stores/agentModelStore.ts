import { Store } from "@tanstack/store";
import type { AgentProcessHandle, AgentSessionState, MODEL_META, RENDERER_MODEL_META } from "@argos/shared/presenter";
import { ModelType } from "@argos/shared/model";
import { createConfigClient } from "../../api/ConfigClient";

export interface AgentModelRefreshResult {
  rendererModels: Array<RENDERER_MODEL_META>;
  modelMetas: Array<MODEL_META>;
}

interface AgentModelState {
  agentModels: Record<string, Array<RENDERER_MODEL_META>>;
  sessionStatus: Record<string, AgentSessionState>;
  processStatus: Record<string, AgentProcessHandle>;
}

const configClient = createConfigClient();

const agentModelStore = new Store<AgentModelState>({
  agentModels: {},
  sessionStatus: {},
  processStatus: {},
});

export const refreshAgentModels = async (providerId: string): Promise<AgentModelRefreshResult> => {
  if (providerId !== "acp") {
    agentModelStore.setState((prev) => ({
      ...prev,
      agentModels: { ...prev.agentModels, [providerId]: [] },
    }));
    return { rendererModels: [], modelMetas: [] };
  }

  const acpEnabled = await configClient.getAcpEnabled();
  if (!acpEnabled) {
    agentModelStore.setState((prev) => ({
      ...prev,
      agentModels: { ...prev.agentModels, [providerId]: [] },
    }));
    return { rendererModels: [], modelMetas: [] };
  }

  const agents = await configClient.getAcpAgents();
  const rendererModels: Array<RENDERER_MODEL_META> = agents.map((agent) => ({
    id: agent.id,
    name: agent.name,
    group: "ACP",
    providerId,
    enabled: true,
    isCustom: true,
    contextLength: 8192,
    maxTokens: 4096,
    description: agent.description,
    vision: false,
    functionCall: true,
    explicitFunctionCall: true,
    reasoning: false,
    enableSearch: false,
    type: ModelType.Chat,
  }));

  agentModelStore.setState((prev) => ({
    ...prev,
    agentModels: { ...prev.agentModels, [providerId]: rendererModels },
  }));

  const modelMetas: Array<MODEL_META> = rendererModels.map((model) => ({
    id: model.id,
    name: model.name,
    group: model.group,
    providerId: model.providerId,
    isCustom: true,
    contextLength: model.contextLength,
    maxTokens: model.maxTokens,
    description: model.description,
    functionCall: model.functionCall,
    reasoning: model.reasoning,
    enableSearch: model.enableSearch,
    type: model.type,
  }));

  return { rendererModels, modelMetas };
};
