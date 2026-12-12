import type { z } from "zod";
import type { EventContract } from "./common";
import {
  browserActivityChangedEvent,
  browserOpenRequestedEvent,
  browserStatusChangedEvent,
} from "./events/browser.events";
import {
  chatPlanUpdatedEvent,
  chatPromptSuggestionsUpdatedEvent,
  chatStreamCompletedEvent,
  chatStreamDeltaEvent,
  chatStreamFailedEvent,
  chatStreamUpdatedEvent,
} from "./events/chat.events";
import { dialogRequestedEvent } from "./events/dialog.events";
import {
  configCustomPromptsChangedEvent,
  configAgentsChangedEvent,
  configDefaultProjectPathChangedEvent,
  configEntriesChangedEvent,
  configFloatingButtonChangedEvent,
  configLanguageChangedEvent,
  configShortcutKeysChangedEvent,
  configSyncSettingsChangedEvent,
  configSystemPromptsChangedEvent,
  configSystemThemeChangedEvent,
  configThemeChangedEvent,
} from "./events/config.events";
import {
  mcpConfigChangedEvent,
  mcpSamplingCancelledEvent,
  mcpSamplingDecisionEvent,
  mcpSamplingRequestEvent,
  mcpElicitationRequestEvent,
  mcpElicitationDecisionEvent,
  mcpElicitationCancelledEvent,
  mcpServerStartedEvent,
  mcpServerStatusChangedEvent,
  mcpServerStoppedEvent,
  mcpToolCallResultEvent,
  mcpToolCallProgressEvent,
} from "./events/mcp.events";
import { knowledgeFileProgressEvent, knowledgeFileUpdatedEvent } from "./events/knowledge.events";
import {
  modelsChangedEvent,
  modelsConfigChangedEvent,
  modelsStatusChangedEvent,
  modelBatchStatusChangedEvent,
} from "./events/models.events";
import { providersOllamaPullProgressEvent } from "./events/misc.providers.events";
import {
  acpAuthChangedEvent,
  acpAuthElicitationEvent,
  acpAuthElicitationResolvedEvent,
  acpAuthRequiredEvent,
  providersChangedEvent,
} from "./events/providers.events";
import { settingsChangedEvent } from "./events/settings.events";
import { startupWorkloadChangedEvent } from "./events/startup.events";
import {
  sessionsAcpCommandsReadyEvent,
  sessionsAcpConfigOptionsReadyEvent,
  sessionsPendingInputsChangedEvent,
  sessionsStatusChangedEvent,
  sessionsUpdatedEvent,
} from "./events/sessions.events";
import { skillsCatalogChangedEvent, skillsSessionChangedEvent } from "./events/skills.events";
import { terminalExitEvent, terminalOutputEvent } from "./events/terminal.events";
import { triggersUpdatedEvent } from "./events/triggers.events";
import {
  syncBackupCompletedEvent,
  syncBackupErrorEvent,
  syncBackupStartedEvent,
  syncBackupStatusChangedEvent,
  syncImportCompletedEvent,
  syncImportErrorEvent,
  syncImportStartedEvent,
} from "./events/sync.events";
import {
  upgradeErrorEvent,
  upgradeProgressEvent,
  upgradeStatusChangedEvent,
  upgradeWillRestartEvent,
} from "./events/upgrade.events";
import { windowStateChangedEvent } from "./events/window.events";
import { workspaceInvalidatedEvent } from "./events/workspace.events";
import { notificationsDatabaseRepairSuggestedEvent, notificationsShowErrorEvent } from "./events/notifications.events";
import {
  providersRateLimitConfigUpdatedEvent,
  providersRateLimitLimitExceededEvent,
  providersRateLimitRequestExecutedEvent,
  providersRateLimitRequestQueuedEvent,
} from "./events/rate-limit.events";

export * from "./events/browser.events";
export * from "./events/chat.events";
export * from "./events/config.events";
export * from "./events/dialog.events";
export * from "./events/knowledge.events";
export * from "./events/mcp.events";
export * from "./events/misc.providers.events";
export * from "./events/models.events";
export * from "./events/providers.events";
export * from "./events/settings.events";
export * from "./events/startup.events";
export * from "./events/sessions.events";
export * from "./events/skills.events";
export * from "./events/sync.events";
export * from "./events/terminal.events";
export * from "./events/triggers.events";
export * from "./events/upgrade.events";
export * from "./events/window.events";
export * from "./events/workspace.events";

export const ARGOS_EVENT_CATALOG = {
  [windowStateChangedEvent.name]: windowStateChangedEvent,
  [workspaceInvalidatedEvent.name]: workspaceInvalidatedEvent,
  [notificationsShowErrorEvent.name]: notificationsShowErrorEvent,
  [notificationsDatabaseRepairSuggestedEvent.name]: notificationsDatabaseRepairSuggestedEvent,
  [providersRateLimitConfigUpdatedEvent.name]: providersRateLimitConfigUpdatedEvent,
  [providersRateLimitRequestQueuedEvent.name]: providersRateLimitRequestQueuedEvent,
  [providersRateLimitRequestExecutedEvent.name]: providersRateLimitRequestExecutedEvent,
  [providersRateLimitLimitExceededEvent.name]: providersRateLimitLimitExceededEvent,
  [browserActivityChangedEvent.name]: browserActivityChangedEvent,
  [browserOpenRequestedEvent.name]: browserOpenRequestedEvent,
  [browserStatusChangedEvent.name]: browserStatusChangedEvent,
  [settingsChangedEvent.name]: settingsChangedEvent,
  [startupWorkloadChangedEvent.name]: startupWorkloadChangedEvent,
  [sessionsUpdatedEvent.name]: sessionsUpdatedEvent,
  [sessionsStatusChangedEvent.name]: sessionsStatusChangedEvent,
  [sessionsPendingInputsChangedEvent.name]: sessionsPendingInputsChangedEvent,
  [sessionsAcpCommandsReadyEvent.name]: sessionsAcpCommandsReadyEvent,
  [triggersUpdatedEvent.name]: triggersUpdatedEvent,
  [sessionsAcpConfigOptionsReadyEvent.name]: sessionsAcpConfigOptionsReadyEvent,
  [configLanguageChangedEvent.name]: configLanguageChangedEvent,
  [configEntriesChangedEvent.name]: configEntriesChangedEvent,
  [configThemeChangedEvent.name]: configThemeChangedEvent,
  [configSystemThemeChangedEvent.name]: configSystemThemeChangedEvent,
  [configFloatingButtonChangedEvent.name]: configFloatingButtonChangedEvent,
  [configSyncSettingsChangedEvent.name]: configSyncSettingsChangedEvent,
  [configDefaultProjectPathChangedEvent.name]: configDefaultProjectPathChangedEvent,
  [configAgentsChangedEvent.name]: configAgentsChangedEvent,
  [configShortcutKeysChangedEvent.name]: configShortcutKeysChangedEvent,
  [configSystemPromptsChangedEvent.name]: configSystemPromptsChangedEvent,
  [configCustomPromptsChangedEvent.name]: configCustomPromptsChangedEvent,
  [providersChangedEvent.name]: providersChangedEvent,
  [acpAuthRequiredEvent.name]: acpAuthRequiredEvent,
  [acpAuthChangedEvent.name]: acpAuthChangedEvent,
  [acpAuthElicitationEvent.name]: acpAuthElicitationEvent,
  [acpAuthElicitationResolvedEvent.name]: acpAuthElicitationResolvedEvent,
  [providersOllamaPullProgressEvent.name]: providersOllamaPullProgressEvent,
  [modelsChangedEvent.name]: modelsChangedEvent,
  [modelsStatusChangedEvent.name]: modelsStatusChangedEvent,
  [modelBatchStatusChangedEvent.name]: modelBatchStatusChangedEvent,
  [modelsConfigChangedEvent.name]: modelsConfigChangedEvent,
  [chatStreamUpdatedEvent.name]: chatStreamUpdatedEvent,
  [chatStreamDeltaEvent.name]: chatStreamDeltaEvent,
  [chatStreamCompletedEvent.name]: chatStreamCompletedEvent,
  [chatStreamFailedEvent.name]: chatStreamFailedEvent,
  [chatPlanUpdatedEvent.name]: chatPlanUpdatedEvent,
  [chatPromptSuggestionsUpdatedEvent.name]: chatPromptSuggestionsUpdatedEvent,
  [skillsCatalogChangedEvent.name]: skillsCatalogChangedEvent,
  [skillsSessionChangedEvent.name]: skillsSessionChangedEvent,
  [terminalOutputEvent.name]: terminalOutputEvent,
  [terminalExitEvent.name]: terminalExitEvent,
  [mcpServerStartedEvent.name]: mcpServerStartedEvent,
  [mcpServerStoppedEvent.name]: mcpServerStoppedEvent,
  [mcpConfigChangedEvent.name]: mcpConfigChangedEvent,
  [mcpServerStatusChangedEvent.name]: mcpServerStatusChangedEvent,
  [mcpToolCallResultEvent.name]: mcpToolCallResultEvent,
  [mcpToolCallProgressEvent.name]: mcpToolCallProgressEvent,
  [mcpSamplingRequestEvent.name]: mcpSamplingRequestEvent,
  [mcpSamplingDecisionEvent.name]: mcpSamplingDecisionEvent,
  [mcpSamplingCancelledEvent.name]: mcpSamplingCancelledEvent,
  [mcpElicitationRequestEvent.name]: mcpElicitationRequestEvent,
  [mcpElicitationDecisionEvent.name]: mcpElicitationDecisionEvent,
  [mcpElicitationCancelledEvent.name]: mcpElicitationCancelledEvent,
  [knowledgeFileUpdatedEvent.name]: knowledgeFileUpdatedEvent,
  [knowledgeFileProgressEvent.name]: knowledgeFileProgressEvent,
  [syncBackupStartedEvent.name]: syncBackupStartedEvent,
  [syncBackupCompletedEvent.name]: syncBackupCompletedEvent,
  [syncBackupErrorEvent.name]: syncBackupErrorEvent,
  [syncBackupStatusChangedEvent.name]: syncBackupStatusChangedEvent,
  [syncImportStartedEvent.name]: syncImportStartedEvent,
  [syncImportCompletedEvent.name]: syncImportCompletedEvent,
  [syncImportErrorEvent.name]: syncImportErrorEvent,
  [upgradeStatusChangedEvent.name]: upgradeStatusChangedEvent,
  [upgradeProgressEvent.name]: upgradeProgressEvent,
  [upgradeWillRestartEvent.name]: upgradeWillRestartEvent,
  [upgradeErrorEvent.name]: upgradeErrorEvent,
  [dialogRequestedEvent.name]: dialogRequestedEvent,
} satisfies Record<string, EventContract>;

export type ArgosEventCatalog = typeof ARGOS_EVENT_CATALOG;
export type ArgosEventName = keyof ArgosEventCatalog;
export type ArgosEventContract<T extends ArgosEventName> = ArgosEventCatalog[T];
export type ArgosEventPayload<T extends ArgosEventName> = z.output<ArgosEventContract<T>["payload"]>;

export type ArgosEventEnvelope<T extends ArgosEventName = ArgosEventName> = {
  name: T;
  payload: ArgosEventPayload<T>;
};

export function hasArgosEventContract(name: string): name is ArgosEventName {
  return Object.prototype.hasOwnProperty.call(ARGOS_EVENT_CATALOG, name);
}

export function getArgosEventContract<T extends ArgosEventName>(name: T): ArgosEventContract<T> {
  return ARGOS_EVENT_CATALOG[name];
}
