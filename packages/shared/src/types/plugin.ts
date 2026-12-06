import type { JsonValue } from "@argos/shared-contracts/common";

export const OFFICIAL_PLUGIN_SOURCE = "argos-official";

/** The only plugin allowed to declare the embedded runtime adapter. */
export const CUA_PLUGIN_ID = "com.argos.plugins.cua";
export const CUA_RUNTIME_ID = "cua-driver";

/**
 * Error message the daemon-hosted plugin presenter returns when a plugin action
 * requires Electron capabilities. Plugin settings hosts match on this constant
 * and retry the action through the desktop-only
 * `plugins.invokeDesktopAction` route.
 */
export const DESKTOP_ONLY_PLUGIN_ACTION_ERROR = "This plugin action is only supported in the desktop app";

export type PluginCapability =
  | "runtime.manage"
  | "mcp.register"
  | "skills.register"
  | "settings.contribute"
  | "shell.openExternal"
  | "shell.openPath"
  | "process.execDeclared";

export type PluginActivationEvent = "onEnable";
export type PluginResourceKind = "runtime" | "mcpServer" | "skill" | "settings" | "toolPolicy";
export type PluginRuntimeType = "external-helper";
export type PluginRuntimeAdapter = "cua-embedded-v1";
export type PluginMcpStartMode = "eager" | "onDemand";
export type PluginMcpSurface = "tools" | "prompts" | "resources";
export type PluginProcessEnvInheritance = "legacy" | "minimal";
export type PluginRuntimeState = "missing" | "installed" | "running" | "error";
export type PluginRuntimeLifecycleState =
  | "registered"
  | "starting"
  | "running"
  | "stopping"
  | "stopped"
  | "quarantined"
  | "error";
export type PluginTrustState = "trusted" | "untrusted" | "development";
export type PluginToolPolicyDecision = "allow" | "ask" | "deny";

export interface CuaEmbeddedRuntimeContract {
  hostBundleId: string;
  driverVersion: string;
  contractVersion: string;
  toolsListSchemaVersion: string;
  capabilityVersion: string;
  mcpProtocolVersion: string;
}

export interface PluginEngineManifest {
  argos: string;
  platforms: Array<string>;
  targets?: Array<string>;
}

export interface PluginSourceManifest {
  type: typeof OFFICIAL_PLUGIN_SOURCE;
  url: string;
  publisher: string;
  signature?: string;
  checksum?: string;
}

export interface PluginSettingsManifest {
  entry: string;
  preloadTypes: string;
}

export interface PluginRuntimeManifest {
  id: string;
  type: PluginRuntimeType;
  displayName: string;
  detect: Array<string>;
  adapter?: PluginRuntimeAdapter;
  adapterContract?: CuaEmbeddedRuntimeContract;
  integrityDescriptor?: string;
  install?: {
    mode: "user-confirmed";
    provider: string;
    strategy: string;
    minVersion?: string;
    guideUrl?: string;
  };
}

export interface PluginMcpServerManifest {
  id: string;
  displayName: string;
  transport: "stdio";
  command: string;
  args: Array<string>;
  env?: Record<string, string>;
  /** @deprecated MCP permissions are host-owned; retained only for manifest compatibility. */
  autoApprove?: Array<string>;
  startMode?: PluginMcpStartMode;
  surfaces?: Array<PluginMcpSurface>;
  toolCatalog?: string;
  inheritEnv?: PluginProcessEnvInheritance;
}

export interface PluginSkillManifest {
  id: string;
  path: string;
  scope: "agent";
}

export interface PluginSettingsContributionManifest {
  id: string;
  title: string;
  placement: "plugins";
  entry: string;
  preloadTypes: string;
}

export interface PluginToolPolicyManifest {
  serverId: string;
  tools: Record<string, PluginToolPolicyDecision>;
}

export interface ArgosPluginManifest {
  id: string;
  name: string;
  version: string;
  publisher: string;
  engines: PluginEngineManifest;
  activationEvents: Array<PluginActivationEvent>;
  capabilities: Array<PluginCapability>;
  source: PluginSourceManifest;
  settings?: PluginSettingsManifest;
  runtime?: PluginRuntimeManifest;
  mcpServers?: Array<PluginMcpServerManifest>;
  skills?: Array<PluginSkillManifest>;
  settingsContributions?: Array<PluginSettingsContributionManifest>;
  toolPolicies?: Array<PluginToolPolicyManifest>;
}

export interface PluginInstallationRecord {
  pluginId: string;
  version: string;
  path: string;
  enabled: boolean;
  trusted: boolean;
  source: typeof OFFICIAL_PLUGIN_SOURCE | "development";
  installedAt: number;
  updatedAt: number;
}

export interface PluginResourceRecord {
  pluginId: string;
  kind: PluginResourceKind;
  key: string;
  payload: JsonValue;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface RuntimeDependencyRecord {
  pluginId: string;
  runtimeId: string;
  provider: string;
  command?: string;
  helperAppPath?: string;
  version?: string;
  installSource?: string;
  state: PluginRuntimeState;
  lastError?: string;
  checkedAt: number;
}

export interface PluginRuntimeStatus {
  runtimeId: string;
  displayName: string;
  state: PluginRuntimeState;
  command?: string;
  helperAppPath?: string;
  version?: string;
  lastError?: string;
  checkedAt?: number;
}

export interface PluginMcpRuntimeStatus {
  serverId: string;
  enabled: boolean;
  running: boolean;
  lastError?: string;
  lifecycleState?: PluginRuntimeLifecycleState;
  quarantinedAt?: number;
  integrityError?: string;
}

export interface PluginSettingsContribution {
  id: string;
  ownerPluginId: string;
  title: string;
  placement: "plugins";
  entry: string;
  preloadTypes: string;
}

export interface PluginListItem {
  id: string;
  name: string;
  version: string;
  publisher: string;
  installed: boolean;
  enabled: boolean;
  trusted: boolean;
  trustState: PluginTrustState;
  official: boolean;
  capabilities: Array<PluginCapability>;
  runtime?: PluginRuntimeStatus;
  mcpServers?: Array<PluginMcpRuntimeStatus>;
  settings?: PluginSettingsContribution;
  activationError?: string;
}

export interface PluginActionResult {
  ok: boolean;
  status?: PluginListItem;
  data?: JsonValue;
  error?: string;
}

export interface PluginInvokeActionRequest {
  pluginId: string;
  actionId: string;
  payload?: JsonValue;
}

export interface PluginSettingsApiStatus {
  pluginId: string;
  platform: string;
  arch: string;
  enabled: boolean;
  runtime?: PluginRuntimeStatus;
  mcpServers?: Array<PluginMcpRuntimeStatus>;
  activationError?: string;
}
