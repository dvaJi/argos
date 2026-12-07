import { describe, expect, test } from "bun:test";
import { acpModelLabel, buildModelGroups, filterModelGroups, findAcpModelOption } from "./models";

describe("argos models", () => {
  const providers = [
    { id: "anthropic", name: "Anthropic", enable: true },
    { id: "openai", name: "OpenAI", enable: false },
    { id: "ollama", name: "Ollama", enable: true },
    { id: "acp", name: "ACP", enable: true },
  ];
  const lists = new Map([
    [
      "anthropic",
      {
        providerModels: [
          { id: "claude-a", name: "Claude A" },
          { id: "claude-b", name: "Claude B" },
          { id: "embed", name: "Embed", type: "embedding" },
        ],
        customModels: [{ id: "my-proxy", name: "" }],
      },
    ],
    ["openai", { providerModels: [{ id: "gpt", name: "GPT" }], customModels: [] }],
    ["ollama", { providerModels: [{ id: "llama", name: "Llama" }], customModels: [] }],
    ["acp", { providerModels: [{ id: "claude-code", name: "Claude Code" }], customModels: [] }],
  ]);
  const statuses = [
    { providerId: "anthropic", modelId: "claude-a", enabled: true },
    { providerId: "anthropic", modelId: "embed", enabled: true },
    { providerId: "openai", modelId: "gpt", enabled: true },
    { providerId: "acp", modelId: "claude-code", enabled: true },
  ];

  test("only enabled chat models of enabled providers; custom models count until switched off", () => {
    expect(buildModelGroups(providers, statuses, lists)).toEqual([
      {
        providerId: "anthropic",
        providerName: "Anthropic",
        models: [
          { providerId: "anthropic", modelId: "claude-a", name: "Claude A" },
          { providerId: "anthropic", modelId: "my-proxy", name: "my-proxy" },
        ],
      },
    ]);
    const off = [...statuses, { providerId: "anthropic", modelId: "my-proxy", enabled: false }];
    expect(buildModelGroups(providers, off, lists)[0]?.models.map((model) => model.modelId)).toEqual(["claude-a"]);
  });

  test("search matches model names, ids and providers", () => {
    const groups = buildModelGroups(providers, statuses, lists);
    expect(filterModelGroups(groups, "proxy")[0]?.models.map((model) => model.modelId)).toEqual(["my-proxy"]);
    expect(filterModelGroups(groups, "anthro")).toEqual(groups);
    expect(filterModelGroups(groups, "nothing")).toEqual([]);
  });
});

test("acp model option is found by category or by name", () => {
  const select = (id: string, category: string | null) => ({
    id,
    label: id,
    type: "select" as const,
    category,
    currentValue: "b",
    options: [
      { value: "a", label: "Model A" },
      { value: "b", label: "Model B", description: "fast" },
    ],
  });
  const option = findAcpModelOption([select("mode", "mode"), select("x", "model")]);
  expect(option).toEqual({
    configId: "x",
    current: "b",
    choices: [
      { value: "a", label: "Model A", description: null },
      { value: "b", label: "Model B", description: "fast" },
    ],
  });
  expect(option && acpModelLabel(option)).toBe("Model B");
  expect(findAcpModelOption([select("model_id", null)])?.configId).toBe("model_id");
  expect(findAcpModelOption([select("thinking", null)])).toBeNull();
});
