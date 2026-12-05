import type { ArgosBridge } from "@argos/shared-contracts/bridge";
import {
  acpAuthChangedEvent,
  acpAuthElicitationEvent,
  acpAuthElicitationResolvedEvent,
  acpAuthRequiredEvent,
  providersChangedEvent,
  providersOllamaPullProgressEvent,
} from "@argos/shared-contracts/events";
import {
  providersAddRoute,
  providersGetAcpAgentDiagnosticsRoute,
  providersStartAcpAuthRoute,
  providersRespondAcpAuthElicitationRoute,
  providersWriteAcpAuthInputRoute,
  providersCancelAcpAuthRoute,
  providersGetAcpProcessConfigOptionsRoute,
  providersGetRateLimitStatusRoute,
  providersImportApplyRoute,
  providersImportScanRoute,
  providersListDefaultsRoute,
  providersListModelsRoute,
  providersListOllamaModelsRoute,
  providersListOllamaRunningModelsRoute,
  providersListRoute,
  providersListSummariesRoute,
  providersPullOllamaModelRoute,
  providersRefreshModelsRoute,
  providersRefreshProviderDbRoute,
  providersRemoveRoute,
  providersReorderRoute,
  providersRunAcpDebugActionRoute,
  providersSetByIdRoute,
  providersTestConnectionRoute,
  providersUpdateRoute,
  providersWarmupAcpProcessRoute,
  providersGetKeyStatusRoute,
  providersUpdateRateLimitRoute,
  providersSyncModelScopeMcpServersRoute,
} from "@argos/shared-contracts/routes";
import type { ProviderImportSelection } from "@argos/shared/providerImport";
import type { AcpDebugRequest, LLM_PROVIDER } from "@argos/shared/presenter";
import { getArgosBridge } from "./core";

export function createProviderClient(bridge: ArgosBridge = getArgosBridge()) {
  async function getProviders() {
    const result = await bridge.invoke(providersListRoute.name, {});
    return result.providers;
  }

  async function getProviderSummaries() {
    const result = await bridge.invoke(providersListSummariesRoute.name, {});
    return result.providers;
  }

  async function getDefaultProviders() {
    const result = await bridge.invoke(providersListDefaultsRoute.name, {});
    return result.providers;
  }

  async function setProviderById(providerId: string, provider: LLM_PROVIDER) {
    const result = await bridge.invoke(providersSetByIdRoute.name, {
      providerId,
      provider,
    });
    return result.provider;
  }

  async function updateProviderAtomic(providerId: string, updates: Partial<LLM_PROVIDER>) {
    const result = await bridge.invoke(providersUpdateRoute.name, {
      providerId,
      updates,
    });
    return result.requiresRebuild;
  }

  async function addProviderAtomic(provider: LLM_PROVIDER) {
    const result = await bridge.invoke(providersAddRoute.name, { provider });
    return result.provider;
  }

  async function removeProviderAtomic(providerId: string) {
    const result = await bridge.invoke(providersRemoveRoute.name, { providerId });
    return result.removed;
  }

  async function reorderProvidersAtomic(providers: Array<LLM_PROVIDER>) {
    const result = await bridge.invoke(providersReorderRoute.name, { providers });
    return result.providers;
  }

  async function listModels(providerId: string) {
    return await bridge.invoke(providersListModelsRoute.name, { providerId });
  }

  async function testConnection(input: { providerId: string; modelId?: string }) {
    return await bridge.invoke(providersTestConnectionRoute.name, input);
  }

  async function getProviderRateLimitStatus(providerId: string) {
    const result = await bridge.invoke(providersGetRateLimitStatusRoute.name, { providerId });
    return result.status;
  }

  async function refreshModels(providerId: string) {
    return await bridge.invoke(providersRefreshModelsRoute.name, { providerId });
  }

  async function listOllamaModels(providerId: string) {
    const result = await bridge.invoke(providersListOllamaModelsRoute.name, { providerId });
    return result.models;
  }

  async function listOllamaRunningModels(providerId: string) {
    const result = await bridge.invoke(providersListOllamaRunningModelsRoute.name, {
      providerId,
    });
    return result.models;
  }

  async function pullOllamaModels(providerId: string, modelName: string) {
    const result = await bridge.invoke(providersPullOllamaModelRoute.name, {
      providerId,
      modelName,
    });
    return result.success;
  }

  async function warmupAcpProcess(agentId: string, workdir?: string) {
    return await bridge.invoke(providersWarmupAcpProcessRoute.name, {
      agentId,
      workdir,
    });
  }

  async function getAcpProcessConfigOptions(agentId: string, workdir?: string) {
    const result = await bridge.invoke(providersGetAcpProcessConfigOptionsRoute.name, {
      agentId,
      workdir,
    });
    return result.state;
  }

  async function runAcpDebugAction(input: Omit<AcpDebugRequest, "webContentsId">) {
    return await bridge.invoke(providersRunAcpDebugActionRoute.name, input);
  }

  async function getKeyStatus(providerId: string) {
    const result = await bridge.invoke(providersGetKeyStatusRoute.name, { providerId });
    return result.status;
  }

  async function refreshProviderDb(force = false) {
    const result = await bridge.invoke(providersRefreshProviderDbRoute.name, { force });
    return result;
  }

  async function updateProviderRateLimit(providerId: string, enabled: boolean, qpsLimit: number) {
    const result = await bridge.invoke(providersUpdateRateLimitRoute.name, { providerId, enabled, qpsLimit });
    return result.success;
  }

  async function syncModelScopeMcpServers(providerId: string, syncOptions?: { timeout?: number; retryCount?: number }) {
    const result = await bridge.invoke(providersSyncModelScopeMcpServersRoute.name, { providerId, syncOptions });
    return result.result;
  }

  async function getAcpAgentDiagnostics(agentId: string, workdir?: string | null) {
    const result = await bridge.invoke(providersGetAcpAgentDiagnosticsRoute.name, { agentId, workdir });
    return result.diagnostics;
  }

  async function startAcpAuth(input: { agentId: string; workdir?: string; methodId: string }) {
    return await bridge.invoke(providersStartAcpAuthRoute.name, input);
  }

  async function writeAcpAuthInput(agentId: string, runId: string, data: string) {
    return await bridge.invoke(providersWriteAcpAuthInputRoute.name, { agentId, runId, data });
  }

  async function cancelAcpAuth(agentId: string) {
    return await bridge.invoke(providersCancelAcpAuthRoute.name, { agentId });
  }

  async function scanProviderImports() {
    return await bridge.invoke(providersImportScanRoute.name, {});
  }

  async function applyProviderImports(sessionId: string, selections: Array<ProviderImportSelection>) {
    return await bridge.invoke(providersImportApplyRoute.name, {
      sessionId,
      selections: selections.map((selection) => {
        const providerOptions = selection.providerOptions
          ? Object.fromEntries(
              Object.entries(selection.providerOptions).map(([providerId, options]) => [
                providerId,
                {
                  targetApiType: options.targetApiType,
                },
              ]),
            )
          : undefined;

        return {
          sourceId: selection.sourceId,
          providerIds: [...selection.providerIds],
          ...(providerOptions ? { providerOptions } : {}),
        };
      }),
    });
  }

  function onProvidersChanged(
    listener: (payload: {
      reason:
        | "providers"
        | "provider-atomic-update"
        | "provider-batch-update"
        | "provider-db-loaded"
        | "provider-db-updated";
      providerIds?: Array<string>;
      version: number;
    }) => void,
  ) {
    return bridge.on(providersChangedEvent.name, listener);
  }

  function onOllamaPullProgress(
    listener: (payload: {
      eventId: string;
      providerId: string;
      modelName: string;
      completed?: number;
      total?: number;
      status?: string;
      version: number;
    }) => void,
  ) {
    return bridge.on(providersOllamaPullProgressEvent.name, listener);
  }

  /** Terminal/agent auth flow state transitions + PTY output chunks. */
  function onAcpAuthChanged(
    listener: (payload: {
      agentId: string;
      workdir?: string | null;
      runId?: string | null;
      state: "running" | "ready" | "error" | "cancelled";
      mode?: "agent" | "terminal" | null;
      output?: string | null;
      exitCode?: number | null;
      error?: string | null;
      authStatus?: {
        state: string;
        accounts?: Array<{
          label: string;
          description?: string | null;
          active?: boolean | null;
          name?: string | null;
          email?: string | null;
        }>;
      };
    }) => void,
  ) {
    return bridge.on(acpAuthChangedEvent.name, listener);
  }

  /** Raised when an auth/config-phase ACP elicitation needs the user's input. */
  function onAcpAuthElicitation(
    listener: (payload: {
      requestId: string;
      agentId: string;
      workdir?: string | null;
      mode: string;
      message: string;
      requestedSchema?: unknown;
      url?: string | null;
      elicitationId?: string | null;
      toolCallId?: string | null;
    }) => void,
  ) {
    return bridge.on(acpAuthElicitationEvent.name, listener);
  }

  /** Raised when a pending auth elicitation was answered or cancelled. */
  function onAcpAuthElicitationResolved(listener: (payload: { requestId: string }) => void) {
    return bridge.on(acpAuthElicitationResolvedEvent.name, listener);
  }

  /** Answer a pending auth-phase elicitation. */
  async function respondAcpAuthElicitation(input: {
    requestId: string;
    action: "accept" | "decline" | "cancel";
    content?: Record<string, string | number | boolean | Array<string>>;
  }) {
    return await bridge.invoke(providersRespondAcpAuthElicitationRoute.name, input);
  }

  /** Raised when a normal-flow ACP call fails with `auth_required`. */
  function onAcpAuthRequired(
    listener: (payload: {
      sessionId?: string | null;
      agentId: string;
      workdir?: string | null;
      message: string;
    }) => void,
  ) {
    return bridge.on(acpAuthRequiredEvent.name, listener);
  }

  return {
    getProviders,
    getProviderSummaries,
    getDefaultProviders,
    setProviderById,
    updateProviderAtomic,
    addProviderAtomic,
    removeProviderAtomic,
    reorderProvidersAtomic,
    listModels,
    testConnection,
    getProviderRateLimitStatus,
    refreshModels,
    listOllamaModels,
    listOllamaRunningModels,
    pullOllamaModels,
    warmupAcpProcess,
    getAcpProcessConfigOptions,
    runAcpDebugAction,
    getAcpAgentDiagnostics,
    startAcpAuth,
    writeAcpAuthInput,
    cancelAcpAuth,
    onAcpAuthChanged,
    onAcpAuthElicitation,
    onAcpAuthElicitationResolved,
    respondAcpAuthElicitation,
    onAcpAuthRequired,
    getKeyStatus,
    refreshProviderDb,
    updateProviderRateLimit,
    syncModelScopeMcpServers,
    scanProviderImports,
    applyProviderImports,
    onProvidersChanged,
    onOllamaPullProgress,
  };
}

export type ProviderClient = ReturnType<typeof createProviderClient>;
