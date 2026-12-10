import type * as schema from "@agentclientprotocol/sdk/unstable";
import type { MCPServerConfig } from "@argos/shared/presenter";
import { substituteProjectDir } from "@argos/shared/mcpProjectScope";

const normalizeStringRecordToArray = (
  record: Record<string, unknown> | undefined | null,
): Array<{ name: string; value: string }> => {
  if (!record || typeof record !== "object") {
    return [];
  }
  return Object.entries(record)
    .map(([name, value]) => ({
      name: name?.toString().trim(),
      value: typeof value === "string" ? value : String(value ?? ""),
    }))
    .filter((entry) => entry.name.length > 0);
};

const normalizeHeaders = (
  record: Record<string, string> | undefined | null,
): Array<{ name: string; value: string }> => {
  if (!record || typeof record !== "object") {
    return [];
  }
  return Object.entries(record)
    .map(([name, value]) => ({
      name: name?.toString().trim(),
      value: value?.toString() ?? "",
    }))
    .filter((entry) => entry.name.length > 0);
};

export function convertMcpConfigToAcpFormat(
  serverName: string,
  config: MCPServerConfig,
  options: { projectDir?: string | null } = {},
): schema.McpServer | null {
  if (!config || !serverName) {
    return null;
  }

  if (config.type === "inmemory") {
    return null;
  }

  if (config.type === "stdio") {
    // Project-scoped servers get the session's project folder; without one
    // they are left out rather than started against an arbitrary directory.
    const args = substituteProjectDir(Array.isArray(config.args) ? config.args : [], options.projectDir);
    if (!args) {
      console.warn(`[ACP] Skipping project-scoped MCP server ${serverName}: the session has no project folder.`);
      return null;
    }
    return {
      name: serverName,
      command: config.command,
      args,
      env: normalizeStringRecordToArray(config.env),
    };
  }

  if (config.type === "http" || config.type === "sse") {
    const url = config.baseUrl?.toString().trim();
    if (!url) {
      return null;
    }
    return {
      type: config.type,
      name: serverName,
      url,
      headers: normalizeHeaders(config.customHeaders),
    };
  }

  return null;
}
