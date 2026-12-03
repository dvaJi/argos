import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";

// The desktop suite stubs `fs` and `path` globally (test/setup.ts). This test
// reads the checked-in CUA manifest, writes fixture catalogs into a temp
// plugin dir, and calls the real packaging check, so it needs the real ones
// (same pattern as viteAssetPlugin.test.ts).
vi.doUnmock("fs");
vi.doUnmock("node:fs");
vi.doUnmock("path");
vi.doUnmock("node:path");
const realFs = await vi.importActual<typeof import("node:fs")>("node:fs");
const realOs = await vi.importActual<typeof import("node:os")>("node:os");
const realPath = await vi.importActual<typeof import("node:path")>("node:path");
const { fileURLToPath } = await vi.importActual<typeof import("node:url")>("node:url");
const { scopeCuaToolPolicyToTarget } = await import("../../../../../scripts/package-plugin.mjs");

const repoRoot = fileURLToPath(new URL("../../../../../", import.meta.url));

// The manifest is the source of truth for the CUA tool policy; packaging
// rewrites policies/tool-policy.json from it in catalog order.
const repoManifest = JSON.parse(
  realFs.readFileSync(realPath.join(repoRoot, "plugins/cua/plugin.json"), "utf8"),
) as {
  toolPolicies: Array<{ serverId: string; tools: Record<string, string> }>;
};
const repoPolicyTools = repoManifest.toolPolicies.find((policy) => policy.serverId === "cua-driver")
  ?.tools as Record<string, string>;

// Catalogs are generated from the pinned driver at packaging time (not
// checked in), so the fixtures mirror the upstream v0.72.0 layout: darwin
// additionally ships agent_display, win32 additionally debug_window_info,
// linux additionally the raw mouse buttons.
const darwinOnlyTools = ["agent_display"];
const linuxOnlyTools = ["mouse_button_down", "mouse_button_up", "mouse_drag", "parallel_mouse_drag"];
const win32OnlyTools = ["debug_window_info"];

const catalogTool = (name: string) => ({
  name,
  description: `${name} fixture tool`,
  input_schema: { type: "object", properties: {} },
  read_only: true,
  destructive: false,
  idempotent: true,
});

const catalogNamesFor = (platform: string): string[] => {
  const excluded =
    platform === "darwin"
      ? [...linuxOnlyTools, ...win32OnlyTools]
      : platform === "win32"
        ? [...linuxOnlyTools, ...darwinOnlyTools]
        : [...darwinOnlyTools, ...win32OnlyTools];
  return Object.keys(repoPolicyTools).filter((name) => !excluded.includes(name));
};

const createdPluginDirs: string[] = [];

async function writePluginDir(platform: string, arch: string, tools: Record<string, string>) {
  const pluginDir = realFs.mkdtempSync(realPath.join(realOs.tmpdir(), "argos-cua-policy-"));
  createdPluginDirs.push(pluginDir);
  const relative = `runtime/${platform}/${arch}/tool-catalog.json`;
  realFs.mkdirSync(realPath.dirname(realPath.join(pluginDir, relative)), { recursive: true });
  realFs.writeFileSync(
    realPath.join(pluginDir, relative),
    JSON.stringify({ version: "0.72.0", tools: catalogNamesFor(platform).map(catalogTool) }),
  );
  const manifest = {
    id: "com.argos.plugins.cua",
    toolPolicies: [{ serverId: "cua-driver", tools: { ...tools } }],
    mcpServers: [{ id: "cua-driver", toolCatalog: relative }],
  };
  return { pluginDir, manifest };
}

afterEach(() => {
  for (const dir of createdPluginDirs.splice(0)) {
    realFs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("CUA tool policy packaging", () => {
  it("covers every darwin catalog tool in the policy, agent_display included", async () => {
    // Upstream cua-driver-rs v0.72.0 added the darwin-only agent_display
    // (virtual display for the agent); a policy without it fails master's
    // build-mac (arm64) packaging with a policy/catalog mismatch.
    const tools = { ...repoPolicyTools };
    expect(tools.agent_display).toBe("ask");
    const { pluginDir, manifest } = await writePluginDir("darwin", "arm64", tools);

    expect(() =>
      scopeCuaToolPolicyToTarget(pluginDir, manifest, { targetPlatform: "darwin", targetArch: "arm64" }),
    ).not.toThrow();
    // The policy is rewritten in catalog order without losing any decision.
    expect(Object.keys(manifest.toolPolicies[0].tools)).toEqual(catalogNamesFor("darwin"));
    expect(manifest.toolPolicies[0].tools.agent_display).toBe("ask");
  });

  it("allows the policy's darwin-only tools when packaging other platforms", async () => {
    const { pluginDir, manifest } = await writePluginDir("win32", "x64", { ...repoPolicyTools });
    expect(catalogNamesFor("win32")).not.toContain("agent_display");

    // Without the darwin-only carve-out, win32/linux packaging would flag
    // agent_display as a policy tool missing from their catalogs.
    expect(() =>
      scopeCuaToolPolicyToTarget(pluginDir, manifest, { targetPlatform: "win32", targetArch: "x64" }),
    ).not.toThrow();
  });

  it("fails with the packaging mismatch when the policy misses a catalog tool", async () => {
    const tools = { ...repoPolicyTools };
    delete tools.agent_display;
    const { pluginDir, manifest } = await writePluginDir("darwin", "arm64", tools);

    expect(() =>
      scopeCuaToolPolicyToTarget(pluginDir, manifest, { targetPlatform: "darwin", targetArch: "arm64" }),
    ).toThrow("CUA tool policy/catalog mismatch (missing: agent_display; extra: none)");
  });
});
