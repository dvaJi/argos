import type * as schema from "@agentclientprotocol/sdk/unstable";

export function filterMcpServersByTransportSupport(
  servers: Array<schema.McpServer>,
  mcpCapabilities?: schema.McpCapabilities,
): Array<schema.McpServer> {
  if (!Array.isArray(servers) || servers.length === 0) {
    return [];
  }

  return servers.filter((server) => {
    if ("type" in server) {
      if (server.type === "http") {
        return Boolean(mcpCapabilities?.http);
      }
      if (server.type === "sse") {
        return Boolean(mcpCapabilities?.sse);
      }
      if (server.type === "acp") {
        return Boolean(mcpCapabilities?.acp);
      }
      return false;
    }

    // Stdio transport: all agents must support it.
    return true;
  });
}
