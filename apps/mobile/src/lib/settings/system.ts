// The server itself: its version, the tools it runs agents with, and plugins.
import type { RouteClient } from "./shared";
import { INSTALL_MS, SLOW_MS, UPDATE_MS } from "./shared";

export type UpdateStatus = {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  canSelfUpdate: boolean;
};

export async function fetchUpdateStatus(client: RouteClient, force = false): Promise<UpdateStatus> {
  return (await client.route<{ status: UpdateStatus }>("daemon.getUpdateStatus", { force }, SLOW_MS)).status;
}

/** Installs the latest version; resolves with what to tell the user. */
export async function applyUpdate(client: RouteClient): Promise<string> {
  const result = await client.route<{
    updated: boolean;
    toVersion: string;
    restarting: boolean;
    restartHint: string | null;
  }>("daemon.applyUpdate", {}, UPDATE_MS);
  if (!result.updated) {
    return "The server is already up to date.";
  }
  return result.restarting
    ? `v${result.toVersion} is installed. The server is restarting; the app reconnects by itself.`
    : `v${result.toVersion} is installed. ${result.restartHint ?? "Restart the server to use it."}`;
}

type RawTool = {
  tool: string;
  source: string;
  version: string | null;
  error: string | null;
  install: { phase: string } | null;
  installable?: boolean;
};
export type Tool = { id: string; name: string; detail: string; installing: boolean; installable: boolean };

const TOOL_NAMES: Record<string, string> = {
  node: "Node.js",
  python: "Python",
  bun: "Bun",
  git: "Git",
};
const SOURCES: Record<string, string> = {
  bundled: "Comes with Argos",
  managed: "Installed by Argos",
  system: "From the system",
  custom: "Custom path",
};

export function toTool(raw: RawTool): Tool {
  const found = raw.source !== "unconfigured";
  const installing = raw.install !== null && raw.install.phase !== "idle";
  const state = found ? [raw.version, SOURCES[raw.source] ?? raw.source].filter(Boolean).join(" · ") : "Not installed";
  return {
    id: raw.tool,
    name: TOOL_NAMES[raw.tool] ?? raw.tool,
    detail: installing ? "Installing…" : (raw.error ?? state),
    installing,
    // Older servers don't report it; they could only install these two.
    installable: !found && !installing && (raw.installable ?? (raw.tool === "node" || raw.tool === "uv")),
  };
}

export async function listTools(client: RouteClient): Promise<Array<Tool>> {
  const { tools } = await client.route<{ tools: Array<RawTool> }>("toolchains.list", {}, SLOW_MS);
  return tools.map(toTool);
}

/** Starts the install; `listTools` reports its progress. */
export async function installTool(client: RouteClient, tool: string): Promise<void> {
  await client.route("toolchains.install", { tool });
}

type RawPlugin = { id: string; name: string; version: string; enabled: boolean; activationError?: string };
export type Plugin = { id: string; name: string; detail: string; enabled: boolean };

export async function listPlugins(client: RouteClient): Promise<Array<Plugin>> {
  const { plugins } = await client.route<{ plugins: Array<RawPlugin> }>("plugins.list", {});
  return plugins.map((plugin) => ({
    id: plugin.id,
    name: plugin.name,
    detail: plugin.activationError ?? `v${plugin.version}`,
    enabled: plugin.enabled,
  }));
}

export async function setPluginEnabled(client: RouteClient, pluginId: string, enabled: boolean): Promise<void> {
  const { result } = await client.route<{ result: { ok: boolean; error?: string } }>(
    enabled ? "plugins.enable" : "plugins.disable",
    { pluginId },
    INSTALL_MS,
  );
  if (!result.ok) {
    throw new Error(result.error || "The plugin didn't switch.");
  }
}
