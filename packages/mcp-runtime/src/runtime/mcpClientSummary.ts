import type {
  MCPToolDefinition,
  McpClient as McpClientSummary,
  McpServerInfo,
  PromptListEntry,
  ResourceListEntry,
} from "@argos/shared/presenter";
import type { McpClient } from "./mcpClient";
import { resolveMcpIcons } from "./mcpIcons";
import type { McpIconDeps, McpIconPolicy } from "./mcpIcons";
import { toolDisplayMetadata } from "./toolManager";

/** Icon policy for a server: remote servers pin icons to their own site. */
export function iconPolicyForServer(serverConfig: Record<string, unknown>): McpIconPolicy {
  const type = serverConfig.type;
  const baseUrl = serverConfig.baseUrl;
  if ((type === "http" || type === "sse") && typeof baseUrl === "string") {
    return { serverUrl: baseUrl };
  }
  return {};
}

/** Server identity and instructions, with spec icons resolved to `data:` URIs. */
export async function describeMcpServer(client: McpClient, deps: McpIconDeps = {}): Promise<McpServerInfo | undefined> {
  const info = client.getServerInfo();
  if (!info) {
    return undefined;
  }
  const icon = await resolveMcpIcons(info.icons, iconPolicyForServer(client.serverConfig), deps);
  return {
    name: info.name,
    title: info.title,
    version: info.version,
    description: info.description,
    websiteUrl: info.websiteUrl,
    instructions: info.instructions,
    icon,
  };
}

/**
 * The renderer-facing summary of one running MCP server: its tools (with
 * titles, behaviour hints and icons), prompts, resources and server info.
 */
export async function summarizeMcpClient(client: McpClient, deps: McpIconDeps = {}): Promise<McpClientSummary> {
  const configIcon = String(client.serverConfig.icons ?? "");
  const policy = iconPolicyForServer(client.serverConfig);
  const tools = (await client.listTools()) ?? [];

  const toolDefinitions = await Promise.all(
    tools.map(async (tool): Promise<MCPToolDefinition> => {
      const properties = Object.fromEntries(
        Object.entries(tool.inputSchema.properties ?? {}).map(([name, property]) => {
          const normalized =
            property && typeof property === "object" ? { ...(property as Record<string, unknown>) } : property;
          if (normalized && typeof normalized === "object" && !("description" in normalized)) {
            normalized.description = `Params of ${name}`;
          }
          return [name, normalized];
        }),
      );
      return {
        type: "function",
        function: {
          name: tool.name,
          description: tool.description ?? "",
          parameters: {
            type: "object",
            properties,
            required: Array.isArray(tool.inputSchema.required) ? tool.inputSchema.required : [],
          },
        },
        server: {
          name: client.serverName,
          icons: configIcon,
          description: String(client.serverConfig.description ?? client.serverConfig.descriptions ?? ""),
        },
        ...toolDisplayMetadata(tool),
        icon: await resolveMcpIcons(tool.icons, policy, deps),
      };
    }),
  );

  const summary: McpClientSummary = {
    name: client.serverName,
    icon: configIcon,
    isRunning: client.isServerRunning(),
    tools: toolDefinitions,
    serverInfo: await describeMcpServer(client, deps).catch(() => undefined),
  };

  const prompts = await client.listPrompts().catch((): Array<PromptListEntry> => []);
  if (prompts.length) {
    summary.prompts = await Promise.all(
      prompts.map(async (prompt) => ({
        ...prompt,
        id: prompt.name,
        content: prompt.description ?? "",
        description: prompt.description ?? "",
        arguments: prompt.arguments ?? [],
        icon: await resolveMcpIcons(prompt.icons, policy, deps),
        client: { name: client.serverName, icon: configIcon },
      })),
    );
  }

  const resources = await client.listResources().catch((): Array<ResourceListEntry> => []);
  if (resources.length) {
    summary.resources = await Promise.all(
      resources.map(async (resource) => ({
        ...resource,
        icon: await resolveMcpIcons(resource.icons, policy, deps),
        client: { name: client.serverName, icon: configIcon },
      })),
    );
  }

  return summary;
}
