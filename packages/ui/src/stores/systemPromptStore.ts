import { Store } from "@tanstack/store";
import { useSelector } from "@tanstack/react-store";
import type { SystemPrompt } from "@argos/shared/presenter";
import { createConfigClient } from "../../api/ConfigClient";

const configClient = createConfigClient();

export const systemPromptStore = new Store({
  prompts: [] as SystemPrompt[],
  defaultPromptId: "default",
});

export const loadSystemPrompts = async () => {
  const [prompts, defaultPromptId] = await Promise.all([
    configClient.getSystemPrompts(),
    configClient.getDefaultSystemPromptId(),
  ]);
  systemPromptStore.setState((s) => ({ ...s, prompts, defaultPromptId }));
};

export const addSystemPrompt = async (prompt: SystemPrompt) => {
  await configClient.addSystemPrompt(prompt);
  await loadSystemPrompts();
};

export const updateSystemPrompt = async (promptId: string, updates: Partial<SystemPrompt>) => {
  await configClient.updateSystemPrompt(promptId, updates);
  await loadSystemPrompts();
};

export const deleteSystemPrompt = async (promptId: string) => {
  await configClient.deleteSystemPrompt(promptId);
  await loadSystemPrompts();
};

export const setDefaultSystemPromptId = async (promptId: string) => {
  systemPromptStore.setState((s) => ({ ...s, defaultPromptId: promptId }));
  await configClient.setDefaultSystemPromptId(promptId);
  await loadSystemPrompts();
};

export function useSystemPromptStore() {
  return useSelector(systemPromptStore);
}
