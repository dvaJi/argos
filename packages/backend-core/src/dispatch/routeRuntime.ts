import type { Scheduler } from "../scheduler/scheduler";

export interface IConfigPresenterPort {
  getSetting<T>(key: string): T | undefined;
  setSetting<T>(key: string, value: T): void;
  getProviders(): Array<unknown>;
  getProviderById(id: string): unknown;
  getProviderModels(providerId: string): Array<unknown>;
  getCustomModels(providerId: string): Array<unknown>;
  getAgentType(agentId: string): Promise<string | null>;
  getMcpServers(): unknown;
  getLanguage(): string;
  getTheme(): string;
  getShortcutKeys(): unknown;
  listAgents(): Array<unknown>;
  getSystemPrompts(): Array<unknown>;
  getDefaultSystemPrompt(): unknown;
  getDefaultProjectPath(): string | undefined;
  getFloatingButton(): unknown;
  getKnowledgeConfigs(): unknown;
  getSyncSettings(): unknown;
  getVoiceAiConfig(): unknown;
  getGeminiSafety(): unknown;
  getAwsBedrockCredential(): unknown;
  getAzureApiVersion(): string | undefined;
  getEntries(): Array<unknown>;
  updateEntries(changes: Array<unknown>): void;
}

export interface IProviderPresenterPort {
  check(providerId: string, modelId?: string): Promise<{ isOk: boolean; errorMsg: string | null }>;
  getProviderRateLimitStatus(providerId: string): unknown;
  refreshModels(providerId: string): Promise<void>;
  listOllamaModels(providerId: string): Promise<Array<unknown>>;
  listOllamaRunningModels(providerId: string): Promise<Array<unknown>>;
  pullOllamaModels(providerId: string, modelName: string): Promise<boolean>;
  warmupAcpProcess(agentId: string, workdir?: string): Promise<void>;
}

export type Tier1RouteRuntime = {
  configPresenter: IConfigPresenterPort;
  providerPresenter: IProviderPresenterPort;
  scheduler: Scheduler;
};
