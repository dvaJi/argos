import { unsafeCoerce } from "@argos/shared/lib/coerce";
import type { ArgosBridge } from "@argos/shared-contracts/bridge";
import {
  configAgentsChangedEvent,
  configCustomPromptsChangedEvent,
  configDefaultProjectPathChangedEvent,
  configEntriesChangedEvent,
  configFloatingButtonChangedEvent,
  configLanguageChangedEvent,
  configShortcutKeysChangedEvent,
  configSyncSettingsChangedEvent,
  configSystemPromptsChangedEvent,
  configSystemThemeChangedEvent,
  configThemeChangedEvent,
} from "@argos/shared-contracts/events";
import {
  configAddCustomPromptRoute,
  configAddSystemPromptRoute,
  configClearDefaultSystemPromptRoute,
  configDeleteCustomPromptRoute,
  configDeleteSystemPromptRoute,
  configGetAcpRegistryIconMarkupRoute,
  configGetAcpSharedMcpSelectionsRoute,
  configGetAcpStateRoute,
  configSetAcpEnabledRoute,
  configListAcpRegistryAgentsRoute,
  configRefreshAcpRegistryRoute,
  configSetAcpAgentEnabledRoute,
  configSetAcpAgentEnvOverrideRoute,
  configEnsureAcpAgentInstalledRoute,
  configRepairAcpAgentRoute,
  configUpdateAcpAgentRoute,
  configUninstallAcpRegistryAgentRoute,
  configListManualAcpAgentsRoute,
  configAddManualAcpAgentRoute,
  configUpdateManualAcpAgentRoute,
  configRemoveManualAcpAgentRoute,
  configGetAgentMcpSelectionsRoute,
  configGetAwsBedrockCredentialRoute,
  configCreateArgosAgentRoute,
  configUpdateArgosAgentRoute,
  configChatArgosAgentRoute,
  configDeleteArgosAgentRoute,
  configGetUpdateChannelRoute,
  configSetUpdateChannelRoute,
  configGetProxyModeRoute,
  configSetProxyModeRoute,
  configGetCustomProxyUrlRoute,
  configSetCustomProxyUrlRoute,
  configOpenLoggingFolderRoute,
  configSetMaxFileSizeRoute,
  configGetMaxFileSizeRoute,
  configGetSkillDraftSuggestionsEnabledRoute,
  configSetSkillDraftSuggestionsEnabledRoute,
  configGetHooksNotificationsConfigRoute,
  configSetHooksNotificationsConfigRoute,
  configTestHookCommandRoute,
  configGetAzureApiVersionRoute,
  configGetDefaultProjectPathRoute,
  configGetDefaultSystemPromptRoute,
  configGetFloatingButtonRoute,
  configGetGeminiSafetyRoute,
  configGetKnowledgeConfigsRoute,
  configGetLanguageRoute,
  configGetMcpServersRoute,
  configGetShortcutKeysRoute,
  configGetSyncSettingsRoute,
  configGetSystemPromptsRoute,
  configGetThemeRoute,
  configGetVoiceAiConfigRoute,
  configGeneratePromptTemplateRoute,
  configListAgentsRoute,
  configListCustomPromptsRoute,
  configResetDefaultSystemPromptRoute,
  configResetShortcutKeysRoute,
  configResolveArgosAgentConfigRoute,
  configSetAcpSharedMcpSelectionsRoute,
  configSetAwsBedrockCredentialRoute,
  configSetAzureApiVersionRoute,
  configSetCustomPromptsRoute,
  configSetDefaultProjectPathRoute,
  configSetDefaultSystemPromptIdRoute,
  configSetDefaultSystemPromptRoute,
  configSetFloatingButtonRoute,
  configSetGeminiSafetyRoute,
  configSetKnowledgeConfigsRoute,
  configSetLanguageRoute,
  configSetShortcutKeysRoute,
  configSetSystemPromptsRoute,
  configSetThemeRoute,
  configUpdateCustomPromptRoute,
  configUpdateSyncSettingsRoute,
  configUpdateSystemPromptRoute,
  configUpdateVoiceAiConfigRoute,
} from "@argos/shared-contracts/routes";
import type { ConfigEntryKey, ConfigEntryValues } from "@argos/shared-contracts/routes";
import type {
  AcpAgentInstallState,
  AcpManualAgent,
  AcpRegistryAgent,
  BuiltinKnowledgeConfig,
  HookTestResult,
  HooksNotificationsSettings,
  Prompt,
  ShortcutKeySetting,
  SystemPrompt,
} from "@argos/shared/presenter";
import type { Agent } from "@argos/shared/types/agent-interface";
import type {
  ArgosAgentChatContext,
  ArgosAgentChatMessage,
  ArgosAgentChatResult,
  ArgosAgentDefinition,
} from "@argos/shared/lib/argosAgentChat";
import { getArgosBridge } from "./core";
import { createSettingsClient } from "./SettingsClient";

type VoiceAIConfig = {
  audioFormat: string;
  model: string;
  language: string;
  temperature: number;
  topP: number;
  agentId: string;
};

type GeminiSafetyValue =
  | "BLOCK_NONE"
  | "BLOCK_ONLY_HIGH"
  | "BLOCK_MEDIUM_AND_ABOVE"
  | "BLOCK_LOW_AND_ABOVE"
  | "HARM_BLOCK_THRESHOLD_UNSPECIFIED";

function toPlainKnowledgeConfigs(configs: Array<BuiltinKnowledgeConfig>): Array<BuiltinKnowledgeConfig> {
  return configs.map((config) => {
    const plainConfig: BuiltinKnowledgeConfig = {
      id: config.id,
      description: config.description,
      embedding: {
        providerId: config.embedding.providerId,
        modelId: config.embedding.modelId,
      },
      dimensions: config.dimensions,
      normalized: config.normalized,
      fragmentsNumber: config.fragmentsNumber,
      enabled: config.enabled,
    };

    if (config.rerank) {
      plainConfig.rerank = {
        providerId: config.rerank.providerId,
        modelId: config.rerank.modelId,
      };
    }
    if (typeof config.chunkSize === "number") {
      plainConfig.chunkSize = config.chunkSize;
    }
    if (typeof config.chunkOverlap === "number") {
      plainConfig.chunkOverlap = config.chunkOverlap;
    }
    if (config.separators) {
      plainConfig.separators = [...config.separators];
    }

    return plainConfig;
  });
}

export function createConfigClient(bridge: ArgosBridge = getArgosBridge()) {
  const settingsClient = createSettingsClient(bridge);

  async function getSetting<K extends ConfigEntryKey>(key: K): Promise<ConfigEntryValues[K] | undefined> {
    return await settingsClient.getConfigEntry(key);
  }

  async function setSetting<K extends ConfigEntryKey>(key: K, value: ConfigEntryValues[K]) {
    return await settingsClient.setConfigEntry(key, value);
  }

  async function getLanguage() {
    const result = await bridge.invoke(configGetLanguageRoute.name, {});
    return result.locale;
  }

  async function getRequestedLanguage() {
    const result = await bridge.invoke(configGetLanguageRoute.name, {});
    return result.requestedLanguage;
  }

  async function getLanguageState() {
    return await bridge.invoke(configGetLanguageRoute.name, {});
  }

  async function setLanguage(language: string) {
    return await bridge.invoke(configSetLanguageRoute.name, { language });
  }

  async function getTheme() {
    const result = await bridge.invoke(configGetThemeRoute.name, {});
    return result.theme;
  }

  async function getCurrentThemeIsDark() {
    const result = await bridge.invoke(configGetThemeRoute.name, {});
    return result.isDark;
  }

  async function getThemeState() {
    return await bridge.invoke(configGetThemeRoute.name, {});
  }

  async function setTheme(theme: "dark" | "light" | "system") {
    const result = await bridge.invoke(configSetThemeRoute.name, { theme });
    return result.isDark;
  }

  async function getFloatingButtonEnabled() {
    const result = await bridge.invoke(configGetFloatingButtonRoute.name, {});
    return result.enabled;
  }

  async function setFloatingButtonEnabled(enabled: boolean) {
    return await bridge.invoke(configSetFloatingButtonRoute.name, { enabled });
  }

  async function getSyncEnabled() {
    const result = await bridge.invoke(configGetSyncSettingsRoute.name, {});
    return result.enabled;
  }

  async function setSyncEnabled(enabled: boolean) {
    return await bridge.invoke(configUpdateSyncSettingsRoute.name, { enabled });
  }

  async function getSyncFolderPath() {
    const result = await bridge.invoke(configGetSyncSettingsRoute.name, {});
    return result.folderPath;
  }

  async function setSyncFolderPath(folderPath: string) {
    return await bridge.invoke(configUpdateSyncSettingsRoute.name, { folderPath });
  }

  async function getDefaultProjectPath() {
    const result = await bridge.invoke(configGetDefaultProjectPathRoute.name, {});
    return result.path;
  }

  async function setDefaultProjectPath(path: string | null) {
    return await bridge.invoke(configSetDefaultProjectPathRoute.name, { path });
  }

  async function getShortcutKey(): Promise<ShortcutKeySetting> {
    const result = await bridge.invoke(configGetShortcutKeysRoute.name, {});
    return result.shortcuts;
  }

  async function setShortcutKey(shortcuts: ShortcutKeySetting) {
    return await bridge.invoke(configSetShortcutKeysRoute.name, { shortcuts });
  }

  async function resetShortcutKeys() {
    return await bridge.invoke(configResetShortcutKeysRoute.name, {});
  }

  async function getCustomPrompts(): Promise<Array<Prompt>> {
    const result = await bridge.invoke(configListCustomPromptsRoute.name, {});
    return unsafeCoerce<Array<Prompt>>(result.prompts);
  }

  async function setCustomPrompts(prompts: Array<Prompt>) {
    return await bridge.invoke(configSetCustomPromptsRoute.name, {
      prompts: prompts as any,
    });
  }

  async function addCustomPrompt(prompt: Prompt) {
    return await bridge.invoke(configAddCustomPromptRoute.name, {
      prompt: prompt as any,
    });
  }

  async function updateCustomPrompt(promptId: string, updates: Partial<Prompt>) {
    return await bridge.invoke(configUpdateCustomPromptRoute.name, {
      promptId,
      updates: updates as any,
    });
  }

  async function deleteCustomPrompt(promptId: string) {
    return await bridge.invoke(configDeleteCustomPromptRoute.name, { promptId });
  }

  async function generatePromptTemplate(input: { intent: string; providerId?: string; modelId?: string }) {
    const result = await bridge.invoke(configGeneratePromptTemplateRoute.name, input);
    return unsafeCoerce<{
      name: string;
      description: string;
      category: string;
      tags: Array<string>;
      content: string;
      parameters: Array<{ name: string; description: string; required: boolean }>;
    }>(result.template);
  }

  async function getSystemPrompts(): Promise<Array<SystemPrompt>> {
    const result = await bridge.invoke(configGetSystemPromptsRoute.name, {});
    return unsafeCoerce<Array<SystemPrompt>>(result.prompts);
  }

  async function createArgosAgent(input: unknown) {
    const result = await bridge.invoke(configCreateArgosAgentRoute.name, input as never);
    return result.agent;
  }

  async function updateArgosAgent(agentId: string, updates: unknown) {
    const result = await bridge.invoke(configUpdateArgosAgentRoute.name, { agentId, updates } as never);
    return result.agent;
  }

  async function deleteArgosAgent(agentId: string) {
    const result = await bridge.invoke(configDeleteArgosAgentRoute.name, { agentId });
    return result.removed;
  }

  async function chatArgosAgent(input: {
    mode: "create" | "edit";
    messages: Array<ArgosAgentChatMessage>;
    current?: ArgosAgentDefinition | null;
    context: ArgosAgentChatContext;
    providerId?: string;
    modelId?: string;
  }): Promise<ArgosAgentChatResult> {
    const result = await bridge.invoke(configChatArgosAgentRoute.name, input as never);
    return unsafeCoerce<ArgosAgentChatResult>(result);
  }

  async function getDefaultSystemPromptId() {
    const result = await bridge.invoke(configGetDefaultSystemPromptRoute.name, {});
    return result.defaultPromptId;
  }

  async function getDefaultSystemPrompt() {
    const result = await bridge.invoke(configGetDefaultSystemPromptRoute.name, {});
    return result.prompt;
  }

  async function setDefaultSystemPrompt(prompt: string) {
    return await bridge.invoke(configSetDefaultSystemPromptRoute.name, { prompt });
  }

  async function resetToDefaultPrompt() {
    return await bridge.invoke(configResetDefaultSystemPromptRoute.name, {});
  }

  async function clearSystemPrompt() {
    return await bridge.invoke(configClearDefaultSystemPromptRoute.name, {});
  }

  async function setSystemPrompts(prompts: Array<SystemPrompt>) {
    return await bridge.invoke(configSetSystemPromptsRoute.name, {
      prompts: prompts as any,
    });
  }

  async function addSystemPrompt(prompt: SystemPrompt) {
    return await bridge.invoke(configAddSystemPromptRoute.name, {
      prompt: prompt as any,
    });
  }

  async function updateSystemPrompt(promptId: string, updates: Partial<SystemPrompt>) {
    return await bridge.invoke(configUpdateSystemPromptRoute.name, {
      promptId,
      updates: updates as any,
    });
  }

  async function deleteSystemPrompt(promptId: string) {
    return await bridge.invoke(configDeleteSystemPromptRoute.name, { promptId });
  }

  async function setDefaultSystemPromptId(promptId: string) {
    return await bridge.invoke(configSetDefaultSystemPromptIdRoute.name, { promptId });
  }

  async function getAcpEnabled() {
    const result = await bridge.invoke(configGetAcpStateRoute.name, {});
    return result.enabled;
  }

  async function getAcpAgents() {
    const result = await bridge.invoke(configGetAcpStateRoute.name, {});
    return result.agents;
  }

  type AcpAgents = Awaited<ReturnType<typeof getAcpAgents>>;

  async function setAcpEnabled(enabled: boolean) {
    await bridge.invoke(configSetAcpEnabledRoute.name, { enabled });
  }

  async function listAcpRegistryAgents(): Promise<Array<AcpRegistryAgent>> {
    const result = await bridge.invoke(configListAcpRegistryAgentsRoute.name, {});
    return unsafeCoerce<Array<AcpRegistryAgent>>(result.agents);
  }

  async function refreshAcpRegistry(force?: boolean): Promise<Array<AcpRegistryAgent>> {
    const result = await bridge.invoke(configRefreshAcpRegistryRoute.name, { force });
    return unsafeCoerce<Array<AcpRegistryAgent>>(result.agents);
  }

  async function setAcpAgentEnabled(agentId: string, enabled: boolean) {
    await bridge.invoke(configSetAcpAgentEnabledRoute.name, { agentId, enabled });
  }

  async function setAcpAgentEnvOverride(agentId: string, env: Record<string, string>) {
    await bridge.invoke(configSetAcpAgentEnvOverrideRoute.name, { agentId, env });
  }

  async function ensureAcpAgentInstalled(agentId: string): Promise<AcpAgentInstallState> {
    const result = await bridge.invoke(configEnsureAcpAgentInstalledRoute.name, { agentId });
    return unsafeCoerce<AcpAgentInstallState>(result.installState);
  }

  async function repairAcpAgent(agentId: string): Promise<AcpAgentInstallState> {
    const result = await bridge.invoke(configRepairAcpAgentRoute.name, { agentId });
    return unsafeCoerce<AcpAgentInstallState>(result.installState);
  }

  async function updateAcpAgent(agentId: string): Promise<AcpAgentInstallState> {
    const result = await bridge.invoke(configUpdateAcpAgentRoute.name, { agentId });
    return unsafeCoerce<AcpAgentInstallState>(result.installState);
  }

  async function uninstallAcpRegistryAgent(agentId: string) {
    await bridge.invoke(configUninstallAcpRegistryAgentRoute.name, { agentId });
  }

  async function listManualAcpAgents(): Promise<Array<AcpManualAgent>> {
    const result = await bridge.invoke(configListManualAcpAgentsRoute.name, {});
    return unsafeCoerce<Array<AcpManualAgent>>(result.agents);
  }

  async function addManualAcpAgent(agent: {
    name: string;
    command: string;
    args?: Array<string>;
    env?: Record<string, string>;
    enabled?: boolean;
  }) {
    const result = await bridge.invoke(configAddManualAcpAgentRoute.name, agent);
    return result.agent;
  }

  async function updateManualAcpAgent(
    agentId: string,
    updates: {
      name?: string;
      command?: string;
      args?: Array<string>;
      env?: Record<string, string>;
      enabled?: boolean;
    },
  ) {
    const result = await bridge.invoke(configUpdateManualAcpAgentRoute.name, { agentId, updates });
    return result.agent;
  }

  async function removeManualAcpAgent(agentId: string) {
    const result = await bridge.invoke(configRemoveManualAcpAgentRoute.name, { agentId });
    return result.removed;
  }

  async function listAgents(input?: { agentType?: "argos" | "acp"; ids?: Array<string> }): Promise<Array<Agent>> {
    const result = await bridge.invoke(configListAgentsRoute.name, input ?? {});
    return result.agents;
  }

  async function resolveArgosAgentConfig(agentId: string) {
    const result = await bridge.invoke(configResolveArgosAgentConfigRoute.name, {
      agentId,
    });
    return result.config;
  }

  async function getAgentMcpSelections(agentId: string) {
    const result = await bridge.invoke(configGetAgentMcpSelectionsRoute.name, {
      agentId,
    });
    return result.selections;
  }

  async function getAcpSharedMcpSelections() {
    const result = await bridge.invoke(configGetAcpSharedMcpSelectionsRoute.name, {});
    return result.selections;
  }

  async function setAcpSharedMcpSelections(selections: Array<string>) {
    return await bridge.invoke(configSetAcpSharedMcpSelectionsRoute.name, {
      selections,
    });
  }

  async function getMcpServers() {
    const result = await bridge.invoke(configGetMcpServersRoute.name, {});
    return result.servers;
  }

  async function getKnowledgeConfigs(): Promise<Array<BuiltinKnowledgeConfig>> {
    const result = await bridge.invoke(configGetKnowledgeConfigsRoute.name, {});
    return unsafeCoerce<Array<BuiltinKnowledgeConfig>>(result.configs);
  }

  async function setKnowledgeConfigs(configs: Array<BuiltinKnowledgeConfig>) {
    const result = await bridge.invoke(configSetKnowledgeConfigsRoute.name, {
      configs: toPlainKnowledgeConfigs(configs),
    });
    return unsafeCoerce<Array<BuiltinKnowledgeConfig>>(result.configs);
  }

  async function getAcpRegistryIconMarkup(agentId: string, iconUrl: string) {
    const result = await bridge.invoke(configGetAcpRegistryIconMarkupRoute.name, {
      agentId,
      iconUrl,
    });
    return result.markup;
  }

  async function getVoiceAIConfig(): Promise<VoiceAIConfig> {
    const result = await bridge.invoke(configGetVoiceAiConfigRoute.name, {});
    return result.config;
  }

  async function updateVoiceAIConfig(updates: Partial<VoiceAIConfig>) {
    const result = await bridge.invoke(configUpdateVoiceAiConfigRoute.name, {
      updates,
    });
    return result.config;
  }

  async function getAzureApiVersion() {
    const result = await bridge.invoke(configGetAzureApiVersionRoute.name, {});
    return result.version;
  }

  async function setAzureApiVersion(version: string) {
    return await bridge.invoke(configSetAzureApiVersionRoute.name, { version });
  }

  async function getGeminiSafety(key: string) {
    const result = await bridge.invoke(configGetGeminiSafetyRoute.name, { key });
    return result.value;
  }

  async function setGeminiSafety(key: string, value: GeminiSafetyValue) {
    const result = await bridge.invoke(configSetGeminiSafetyRoute.name, { key, value });
    return result.value;
  }

  async function getAwsBedrockCredential() {
    const result = await bridge.invoke(configGetAwsBedrockCredentialRoute.name, {});
    return result.value;
  }

  async function setAwsBedrockCredential(credential: any) {
    const result = await bridge.invoke(configSetAwsBedrockCredentialRoute.name, {
      credential,
    });
    return result.value;
  }

  // --- Desktop-resident settings surfaces ---

  async function getUpdateChannel() {
    const result = await bridge.invoke(configGetUpdateChannelRoute.name, {});
    return result.channel;
  }

  async function setUpdateChannel(channel: "stable" | "beta") {
    await bridge.invoke(configSetUpdateChannelRoute.name, { channel });
  }

  async function getProxyMode() {
    const result = await bridge.invoke(configGetProxyModeRoute.name, {});
    return result.mode;
  }

  async function setProxyMode(mode: string) {
    await bridge.invoke(configSetProxyModeRoute.name, { mode });
  }

  async function getCustomProxyUrl() {
    const result = await bridge.invoke(configGetCustomProxyUrlRoute.name, {});
    return result.url ?? "";
  }

  async function setCustomProxyUrl(url: string) {
    await bridge.invoke(configSetCustomProxyUrlRoute.name, { url: url || null });
  }

  async function openLoggingFolder() {
    await bridge.invoke(configOpenLoggingFolderRoute.name, {});
  }

  async function setMaxFileSize(size: number) {
    await bridge.invoke(configSetMaxFileSizeRoute.name, { size });
  }

  async function getMaxFileSize() {
    const result = await bridge.invoke(configGetMaxFileSizeRoute.name, {});
    return result.size;
  }

  async function getSkillDraftSuggestionsEnabled() {
    const result = await bridge.invoke(configGetSkillDraftSuggestionsEnabledRoute.name, {});
    return result.enabled;
  }

  async function setSkillDraftSuggestionsEnabled(enabled: boolean) {
    await bridge.invoke(configSetSkillDraftSuggestionsEnabledRoute.name, { enabled });
  }

  async function getHooksNotificationsConfig() {
    const result = await bridge.invoke(configGetHooksNotificationsConfigRoute.name, {});
    return unsafeCoerce<HooksNotificationsSettings>(result.config);
  }

  async function setHooksNotificationsConfig(config: HooksNotificationsSettings) {
    await bridge.invoke(configSetHooksNotificationsConfigRoute.name, { config });
  }

  async function testHookCommand(hookId: string) {
    const result = await bridge.invoke(configTestHookCommandRoute.name, { hookId });
    return result.result as HookTestResult;
  }

  function onLanguageChanged(
    listener: (payload: {
      requestedLanguage: string;
      locale: string;
      direction: "auto" | "rtl" | "ltr";
      version: number;
    }) => void,
  ) {
    return bridge.on(configLanguageChangedEvent.name, listener);
  }

  function onThemeChanged(
    listener: (payload: { theme: "dark" | "light" | "system"; isDark: boolean; version: number }) => void,
  ) {
    return bridge.on(configThemeChangedEvent.name, listener);
  }

  function onSystemThemeChanged(listener: (payload: { isDark: boolean; version: number }) => void) {
    return bridge.on(configSystemThemeChangedEvent.name, listener);
  }

  function onFloatingButtonChanged(listener: (payload: { enabled: boolean; version: number }) => void) {
    return bridge.on(configFloatingButtonChangedEvent.name, listener);
  }

  function onSyncSettingsChanged(
    listener: (payload: { enabled: boolean; folderPath: string; version: number }) => void,
  ) {
    return bridge.on(configSyncSettingsChangedEvent.name, listener);
  }

  function onDefaultProjectPathChanged(listener: (payload: { path: string | null; version: number }) => void) {
    return bridge.on(configDefaultProjectPathChangedEvent.name, listener);
  }

  function onAgentsChanged(
    listener: (payload: { enabled: boolean; agents: AcpAgents; agentIds?: Array<string>; version: number }) => void,
  ) {
    return bridge.on(configAgentsChangedEvent.name, listener);
  }

  function onShortcutKeysChanged(listener: (payload: { shortcuts: ShortcutKeySetting; version: number }) => void) {
    return bridge.on(configShortcutKeysChangedEvent.name, listener);
  }

  function onSystemPromptsChanged(
    listener: (payload: {
      prompts: Array<SystemPrompt>;
      defaultPromptId: string;
      prompt: string;
      version: number;
    }) => void,
  ) {
    return bridge.on(configSystemPromptsChangedEvent.name, listener);
  }

  function onCustomPromptsChanged(listener: (payload: { prompts: Array<Prompt>; version: number }) => void) {
    return bridge.on(configCustomPromptsChangedEvent.name, (payload) => {
      listener({
        ...payload,
        prompts: unsafeCoerce<Array<Prompt>>(payload.prompts),
      });
    });
  }

  function onEntriesChanged(listener: (payload: { changedKeys: Array<string>; version: number }) => void) {
    return bridge.on(configEntriesChangedEvent.name, listener);
  }

  return {
    ...settingsClient,
    getSetting,
    setSetting,
    getLanguage,
    getRequestedLanguage,
    getLanguageState,
    setLanguage,
    getTheme,
    getCurrentThemeIsDark,
    getThemeState,
    setTheme,
    getFloatingButtonEnabled,
    setFloatingButtonEnabled,
    getSyncEnabled,
    setSyncEnabled,
    getSyncFolderPath,
    setSyncFolderPath,
    getDefaultProjectPath,
    setDefaultProjectPath,
    getShortcutKey,
    setShortcutKey,
    resetShortcutKeys,
    getCustomPrompts,
    setCustomPrompts,
    addCustomPrompt,
    updateCustomPrompt,
    deleteCustomPrompt,
    generatePromptTemplate,
    getSystemPrompts,
    createArgosAgent,
    updateArgosAgent,
    deleteArgosAgent,
    chatArgosAgent,
    getDefaultSystemPromptId,
    getDefaultSystemPrompt,
    setDefaultSystemPrompt,
    resetToDefaultPrompt,
    clearSystemPrompt,
    setSystemPrompts,
    addSystemPrompt,
    updateSystemPrompt,
    deleteSystemPrompt,
    setDefaultSystemPromptId,
    getAcpEnabled,
    getAcpAgents,
    setAcpEnabled,
    listAcpRegistryAgents,
    refreshAcpRegistry,
    setAcpAgentEnabled,
    setAcpAgentEnvOverride,
    ensureAcpAgentInstalled,
    repairAcpAgent,
    updateAcpAgent,
    uninstallAcpRegistryAgent,
    listManualAcpAgents,
    addManualAcpAgent,
    updateManualAcpAgent,
    removeManualAcpAgent,
    listAgents,
    resolveArgosAgentConfig,
    getAgentMcpSelections,
    getAcpSharedMcpSelections,
    setAcpSharedMcpSelections,
    getMcpServers,
    getKnowledgeConfigs,
    setKnowledgeConfigs,
    getAcpRegistryIconMarkup,
    getVoiceAIConfig,
    updateVoiceAIConfig,
    getAzureApiVersion,
    setAzureApiVersion,
    getGeminiSafety,
    setGeminiSafety,
    getAwsBedrockCredential,
    setAwsBedrockCredential,
    getUpdateChannel,
    setUpdateChannel,
    getProxyMode,
    setProxyMode,
    getCustomProxyUrl,
    setCustomProxyUrl,
    openLoggingFolder,
    setMaxFileSize,
    getMaxFileSize,
    getSkillDraftSuggestionsEnabled,
    setSkillDraftSuggestionsEnabled,
    getHooksNotificationsConfig,
    setHooksNotificationsConfig,
    testHookCommand,
    onLanguageChanged,
    onThemeChanged,
    onSystemThemeChanged,
    onFloatingButtonChanged,
    onSyncSettingsChanged,
    onDefaultProjectPathChanged,
    onAgentsChanged,
    onShortcutKeysChanged,
    onSystemPromptsChanged,
    onCustomPromptsChanged,
    onEntriesChanged,
  };
}
