export type JsonValue = string | number | boolean | null | { [key: string]: JsonValue } | Array<JsonValue>;

export interface PluginRuntimeStatus {
  runtimeId: string;
  displayName: string;
  state: "missing" | "installed" | "running" | "error";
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
}

export interface PluginActionResult {
  ok: boolean;
  data?: JsonValue;
  error?: string;
}

export interface ArgosPluginSettingsApi {
  getPluginId(): string;
  getStatus(): Promise<{
    pluginId: string;
    platform: string;
    arch: string;
    enabled: boolean;
    runtime?: PluginRuntimeStatus;
    mcpServers?: Array<PluginMcpRuntimeStatus>;
  }>;
  enable(): Promise<PluginActionResult>;
  disable(): Promise<PluginActionResult>;
  invokeAction(actionId: string, payload?: JsonValue): Promise<PluginActionResult>;
}

declare global {
  interface Window {
    argosPlugin: ArgosPluginSettingsApi;
  }
}
