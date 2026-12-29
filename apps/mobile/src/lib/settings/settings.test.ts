import { describe, expect, test } from "bun:test";
import {
  countAgentChats,
  deleteArgosAgent,
  describeAcpAgent,
  installAcpAgent,
  toAcpAgents,
  toggleAgentServer,
} from "./agents";
import { addServer, buildServer, describeServer, setMcpEnabled, setServerEnabled, toServers } from "./mcp";
import { describeProvider, groupProviders, missesKey, sortProviders, toModels, toProvider } from "./providers";
import type { RouteClient } from "./shared";
import { parsePairs, splitCommand } from "./shared";
import { installSkill, skillBody, toSkill } from "./skills";
import { toTool } from "./system";

/** Records calls and answers from `answers` (a function can throw). */
function fakeClient(answers: Record<string, unknown> = {}) {
  const calls: Array<[string, unknown]> = [];
  const route = async (name: string, input: unknown) => {
    calls.push([name, input]);
    const answer = answers[name];
    return typeof answer === "function" ? answer(input) : (answer ?? {});
  };
  return { calls, client: { route } as RouteClient };
}

describe("typed text", () => {
  test("splits a command, keeping quoted spaces and Windows paths", () => {
    expect(splitCommand(`npx -y "@a/b c" --x='1 2' ""`)).toEqual(["npx", "-y", "@a/b c", "--x=1 2", ""]);
    expect(splitCommand(String.raw`"C:\Program Files\node.exe" C:\a\b.js`)).toEqual([
      String.raw`C:\Program Files\node.exe`,
      String.raw`C:\a\b.js`,
    ]);
    expect(splitCommand("  ")).toEqual([]);
  });

  test("reads name and value lines, and doesn't repeat a wrong one", () => {
    expect(parsePairs("A=1\n\n B = x=y \n", "=")).toEqual({ A: "1", B: "x=y" });
    expect(parsePairs("Authorization: Bearer a:b", ":")).toEqual({ Authorization: "Bearer a:b" });
    let message = "";
    try {
      parsePairs("sk-secret", "=");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("=");
    expect(message).not.toContain("sk-secret");
  });
});

describe("providers", () => {
  const raw = { id: "a", name: "A", apiType: "openai", enable: true };

  test("a provider never carries its key", () => {
    const provider = toProvider({ ...raw, apiKey: "sk-secret" });
    expect(provider.hasKey).toBe(true);
    expect(JSON.stringify(provider)).not.toContain("sk-secret");
    expect(toProvider({ ...raw, apiKey: " " }).hasKey).toBe(false);
  });

  test("lists enabled ones first, without the ACP entry", () => {
    const providers = [
      { ...raw, id: "acp" },
      { ...raw, id: "z", name: "Z", enable: false },
      { ...raw, id: "b", name: "B" },
      raw,
    ].map(toProvider);
    expect(sortProviders(providers).map(({ id }) => id)).toEqual(["a", "b", "z"]);
  });

  test("groups what's on, what only needs switching on, and the rest", () => {
    const providers = [
      raw,
      { ...raw, id: "off-key", enable: false, apiKey: "k" },
      { ...raw, id: "off-custom", enable: false, custom: true },
      { ...raw, id: "off", enable: false },
      { ...raw, id: "magpie", enable: false, apiKey: "magpie" },
    ].map(toProvider);
    expect(groupProviders(providers).map((group) => [group.title, group.providers.map(({ id }) => id)])).toEqual([
      ["On", ["a"]],
      ["Ready to switch on", ["off-key", "off-custom"]],
      ["Not set up", ["off", "magpie"]],
    ]);
    expect(groupProviders([])).toEqual([]);
  });

  test("only warns about a missing key where one is needed", () => {
    expect(missesKey(toProvider(raw))).toBe(true);
    expect(describeProvider(toProvider(raw))).toContain("Needs");
    const fine = [
      { ...raw, apiKey: "k" },
      { ...raw, enable: false },
      { ...raw, custom: true },
      { ...raw, id: "ollama", apiType: "ollama" },
      { ...raw, apiType: "vertex" },
    ];
    expect(fine.map((provider) => missesKey(toProvider(provider)))).toEqual(fine.map(() => false));
  });

  test("stored models are off until switched on, custom ones on until switched off", () => {
    const models = toModels(
      { providerModels: [{ id: "m1" }, { id: "m2", name: "Two" }], customModels: [{ id: "c1" }, { id: "m2" }] },
      new Map([["m2", true]]),
    );
    expect(models.map(({ id, name, enabled }) => [id, name, enabled])).toEqual([
      ["m1", "m1", false],
      ["m2", "Two", true],
      ["c1", "c1", true],
    ]);
  });
});

describe("MCP servers", () => {
  const [plugin, remote, local] = toServers(
    {
      local: { type: "stdio", command: "npx", args: ["--token", "secret"], enabled: true },
      remote: { type: "http", baseUrl: "https://user:secret@x.dev/secret?key=secret", enabled: true },
      "a-plugin": { type: "stdio", command: "p", enabled: true, ownerPluginId: "p" },
    },
    [{ name: "remote", isRunning: true, tools: [{ function: { name: "t" } }] }],
  ).sort((a, b) => Number(b.pluginOwned) - Number(a.pluginOwned) || b.name.localeCompare(a.name));
  if (!plugin || !remote || !local) {
    throw new Error("missing servers");
  }

  test("shows the program or host, never what can hold a secret", () => {
    expect([remote.target, local.target]).toEqual(["x.dev", "npx"]);
    expect(JSON.stringify([remote, local])).not.toContain("secret");
    expect(describeServer(remote, true)).toBe("Running · 1 tool");
    expect(describeServer(local, true)).toBe("Not running");
    expect(describeServer(local, false)).toBe("Starts when MCP is on");
  });

  test("switching a server saves it, then starts or stops it", async () => {
    const on = fakeClient();
    await setServerEnabled(on.client, local, true, true);
    expect(on.calls.map(([name]) => name)).toEqual(["mcp.setServerEnabled", "mcp.startServer"]);
    const mcpOff = fakeClient();
    await setServerEnabled(mcpOff.client, local, true, false);
    expect(mcpOff.calls.map(([name]) => name)).toEqual(["mcp.setServerEnabled"]);
    const off = fakeClient();
    await setServerEnabled(off.client, remote, false, true);
    expect(off.calls.map(([name]) => name)).toEqual(["mcp.setServerEnabled", "mcp.stopServer"]);
  });

  test("the main switch leaves plugin servers alone and names the ones that fail", async () => {
    const state = { enabled: false, servers: [plugin, remote, local] };
    const { calls, client } = fakeClient({
      "mcp.startServer": () => {
        throw new Error("no npx");
      },
    });
    expect(await setMcpEnabled(client, state, true)).toEqual(["local"]);
    expect(calls).toEqual([
      ["mcp.setEnabled", { enabled: true }],
      ["mcp.startServer", { serverName: "local" }],
    ]);
  });

  test("builds both kinds, and refuses a name that exists", () => {
    const input = { name: " gh ", kind: "http" as const, target: "https://x.dev/mcp", extra: "X-Key: 1" };
    expect(buildServer(input, [])).toMatchObject({
      name: "gh",
      config: { type: "http", baseUrl: "https://x.dev/mcp", customHeaders: { "X-Key": "1" }, enabled: true },
    });
    expect(buildServer({ ...input, kind: "stdio", target: "npx -y s", extra: "A=1" }, [])).toMatchObject({
      config: { type: "stdio", command: "npx", args: ["-y", "s"], env: { A: "1" } },
    });
    expect(() => buildServer(input, ["GH"])).toThrow("already");
    expect(() => buildServer({ ...input, target: "x.dev" }, [])).toThrow("http");
  });

  test("a server the daemon didn't save is an error", async () => {
    const { client } = fakeClient({ "mcp.addServer": { success: false } });
    const input = { name: "a", kind: "stdio" as const, target: "x", extra: "" };
    await expect(addServer(client, buildServer(input, []))).rejects.toThrow("wasn't saved");
  });
});

describe("agents", () => {
  test("switching an agent's servers: all of them is null, none is an empty list", () => {
    expect(toggleAgentServer(null, ["a", "b"], "a")).toEqual(["b"]);
    expect(toggleAgentServer(["b"], ["a", "b"], "b")).toEqual([]);
    expect(toggleAgentServer([], ["a", "b"], "a")).toEqual(["a"]);
    expect(toggleAgentServer(["a"], ["a", "b"], "b")).toBeNull();
  });

  test("chats are settled before the agent is deleted, and a refusal is an error", async () => {
    const impact = { impact: { totalSessions: 3, emptyDrafts: 1 } };
    const { calls, client } = fakeClient({
      "sessions.getAgentTransferImpact": impact,
      "config.deleteArgosAgent": { removed: true },
    });
    expect(await countAgentChats(client, "x")).toEqual({ total: 3, used: 2 });
    await deleteArgosAgent(client, "x", { kind: "move", toAgentId: "argos" });
    expect(calls.slice(1)).toEqual([
      ["sessions.moveAgentSessions", { fromAgentId: "x", toAgentId: "argos" }],
      ["config.deleteArgosAgent", { agentId: "x" }],
    ]);
    const refused = fakeClient({ "config.deleteArgosAgent": { removed: false } });
    await expect(deleteArgosAgent(refused.client, "x", { kind: "none" })).rejects.toThrow("wasn't deleted");
  });

  test("describes installs and updates", () => {
    const agent = { id: "c", name: "C", version: "2", description: "A coder" };
    const describe_ = (installState: Parameters<typeof toAcpAgents>[0][number]["installState"]) =>
      toAcpAgents([{ ...agent, installState }], []).map(describeAcpAgent)[0];
    expect(describe_(null)).toBe("A coder");
    expect(describe_({ status: "installed", version: "2" })).toBe("v2");
    expect(describe_({ status: "installed", version: "1" })).toBe("v1 · v2 is available");
    expect(describe_({ status: "error", error: "no space" })).toBe("Install failed: no space");
  });

  test("a failed install is an error and doesn't switch the agent on", async () => {
    const { calls, client } = fakeClient({
      "config.ensureAcpAgentInstalled": { installState: { status: "error", error: "no space" } },
    });
    await expect(installAcpAgent(client, "c")).rejects.toThrow("no space");
    await Promise.resolve();
    expect(calls.map(([name]) => name)).toEqual(["config.ensureAcpAgentInstalled"]);
  });
});

describe("skills and runtimes", () => {
  test("only skills kept in the server's own folder can be removed", () => {
    expect(toSkill({ name: "a", source: "global" }).removable).toBe(true);
    expect(toSkill({ name: "a", category: "x" }).removable).toBe(false);
    expect(toSkill({ name: "a", source: "builtin" }).removable).toBe(false);
    expect(toSkill({ name: "a", source: "external", sourceLabel: "Claude" })).toMatchObject({
      origin: "From Claude",
      removable: false,
    });
  });

  test("an existing skill asks first; other failures are errors", async () => {
    const conflict = fakeClient({ "skills.installFromUrl": { result: { success: false, errorCode: "conflict" } } });
    expect(await installSkill(conflict.client, " https://x/a.zip ")).toEqual({ kind: "conflict" });
    expect(conflict.calls[0]?.[1]).toEqual({ url: "https://x/a.zip", options: { overwrite: false } });
    const failed = fakeClient({ "skills.installFromUrl": { result: { success: false, error: "bad zip" } } });
    await expect(installSkill(failed.client, "x")).rejects.toThrow("bad zip");
  });

  test("front matter is left out of a skill's text", () => {
    expect(skillBody("---\r\nname: a\r\n---\r\n# A\n---\nb")).toBe("# A\n---\nb");
    expect(skillBody("# A")).toBe("# A");
  });

  test("a runtime can be installed only when it is missing and not being installed", () => {
    const raw = { tool: "node", source: "unconfigured", version: null, error: null, install: null };
    expect(toTool(raw)).toMatchObject({ name: "Node.js", detail: "Not installed", installable: true });
    expect(toTool({ ...raw, install: { phase: "downloading" } })).toMatchObject({
      installing: true,
      installable: false,
    });
    expect(toTool({ ...raw, source: "system", version: "v22" })).toMatchObject({
      detail: "v22 · From the system",
      installable: false,
    });
  });
});
