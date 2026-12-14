// MCP servers. The server only saves the switches: starting and stopping is up to the client,
// in the same order as the desktop.
import type { RouteClient } from "./shared";
import { SLOW_MS, count, parsePairs, splitCommand } from "./shared";

type RawServer = {
  type?: string;
  command?: string;
  args?: Array<string>;
  baseUrl?: string;
  descriptions?: string;
  enabled?: boolean;
  ownerPluginId?: string;
  source?: string;
};
type RawClient = {
  name: string;
  isRunning: boolean;
  tools?: Array<{ function: { name: string; description?: string } }>;
};

/** Leaves out environment variables, headers and arguments: they can hold secrets. */
export type McpServer = {
  name: string;
  description: string | null;
  /** The program it runs, or the host it connects to. */
  target: string;
  enabled: boolean;
  running: boolean;
  tools: Array<{ name: string; description: string }>;
  /** Comes with a plugin, which switches it on and off. */
  pluginOwned: boolean;
  builtIn: boolean;
};
export type McpState = { enabled: boolean; servers: Array<McpServer> };

/** Without the user info, path and query, where tokens often sit. */
const hostOf = (url: string): string => /^https?:\/\/(?:[^/?#]*@)?([^/?#]+)/i.exec(url)?.[1] ?? "Remote server";

export function toServers(servers: Record<string, RawServer>, clients: Array<RawClient>): Array<McpServer> {
  const running = new Map(clients.map((client) => [client.name, client]));
  return Object.entries(servers)
    .map(([name, raw]): McpServer => {
      const client = running.get(name);
      const builtIn = raw.type === "inmemory";
      const url = raw.baseUrl?.trim();
      return {
        name,
        description: raw.descriptions?.trim() || null,
        target: builtIn ? "Built in" : url ? hostOf(url) : (raw.command ?? ""),
        enabled: raw.enabled === true,
        running: client?.isRunning === true,
        tools: (client?.tools ?? []).map((tool) => ({
          name: tool.function.name,
          description: tool.function.description?.trim() ?? "",
        })),
        pluginOwned: Boolean(raw.ownerPluginId) || raw.source === "plugin",
        builtIn,
      };
    })
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
}

export function describeServer(server: McpServer, mcpEnabled: boolean): string {
  if (server.running) {
    return `Running · ${count(server.tools.length, "tool")}`;
  }
  if (!server.enabled) {
    return "Off";
  }
  return mcpEnabled ? "Not running" : "Starts when MCP is on";
}

export async function fetchMcp(client: RouteClient): Promise<McpState> {
  const [{ enabled }, { servers }, { clients }] = await Promise.all([
    client.route<{ enabled: boolean }>("mcp.getEnabled", {}),
    client.route<{ servers: Record<string, RawServer> }>("mcp.getServers", {}),
    client.route<{ clients: Array<RawClient> }>("mcp.getClients", {}, SLOW_MS),
  ]);
  return { enabled, servers: toServers(servers, clients) };
}

export async function startServer(client: RouteClient, serverName: string): Promise<void> {
  await client.route("mcp.startServer", { serverName }, SLOW_MS);
}

export async function stopServer(client: RouteClient, serverName: string): Promise<void> {
  await client.route("mcp.stopServer", { serverName }, SLOW_MS);
}

/** Turns MCP on or off with its servers; resolves with the ones that didn't start or stop. */
export async function setMcpEnabled(client: RouteClient, state: McpState, enabled: boolean): Promise<Array<string>> {
  await client.route("mcp.setEnabled", { enabled });
  const own = state.servers.filter((server) => !server.pluginOwned);
  const affected = own.filter((server) => (enabled ? server.enabled && !server.running : server.running));
  const results = await Promise.allSettled(
    affected.map((server) => (enabled ? startServer(client, server.name) : stopServer(client, server.name))),
  );
  return affected.filter((_, index) => results[index]?.status === "rejected").map((server) => server.name);
}

export async function setServerEnabled(
  client: RouteClient,
  server: McpServer,
  enabled: boolean,
  mcpEnabled: boolean,
): Promise<void> {
  await client.route("mcp.setServerEnabled", { serverName: server.name, enabled });
  if (enabled && mcpEnabled) {
    await startServer(client, server.name);
  } else if (!enabled && server.running) {
    await stopServer(client, server.name);
  }
}

export type ServerKind = "http" | "sse" | "stdio";
export type NewServer = {
  name: string;
  kind: ServerKind;
  /** The address, or the command line for `stdio`. */
  target: string;
  /** `Header: value` lines, or `KEY=value` ones for `stdio`. */
  extra: string;
};
type ServerConfig = {
  type: ServerKind;
  command: string;
  args: Array<string>;
  env: Record<string, string>;
  descriptions: string;
  icons: string;
  autoApprove: Array<string>;
  enabled: boolean;
  baseUrl?: string;
  customHeaders?: Record<string, string>;
};

/** The config to save, or an error that says what to fix. */
export function buildServer(input: NewServer, existing: Array<string>): { name: string; config: ServerConfig } {
  const name = input.name.trim();
  const target = input.target.trim();
  if (!name) {
    throw new Error("Give the server a name.");
  }
  // Adding a name that exists would replace that server.
  if (existing.some((other) => other.toLowerCase() === name.toLowerCase())) {
    throw new Error(`There is already a server called ${name}.`);
  }
  const base = { descriptions: "", icons: "🔌", autoApprove: [], enabled: true };
  if (input.kind === "stdio") {
    const [command, ...args] = splitCommand(target);
    if (!command) {
      throw new Error("Type the command that starts the server.");
    }
    return { name, config: { ...base, type: "stdio", command, args, env: parsePairs(input.extra, "=") } };
  }
  if (!/^https?:\/\/\S+$/i.test(target)) {
    throw new Error("Type an address that starts with http:// or https://.");
  }
  const customHeaders = parsePairs(input.extra, ":");
  return {
    name,
    config: { ...base, type: input.kind, command: "", args: [], env: {}, baseUrl: target, customHeaders },
  };
}

/** Saves the server; starting it is a separate step, so a failed start keeps what was typed. */
export async function addServer(client: RouteClient, server: { name: string; config: ServerConfig }): Promise<void> {
  const { success } = await client.route<{ success: boolean }>("mcp.addServer", {
    serverName: server.name,
    config: server.config,
  });
  if (!success) {
    throw new Error("The server wasn't saved.");
  }
}

export async function removeServer(client: RouteClient, server: McpServer): Promise<void> {
  if (server.running) {
    await stopServer(client, server.name);
  }
  await client.route("mcp.removeServer", { serverName: server.name });
}
