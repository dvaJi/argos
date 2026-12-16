import { describe, expect, it } from "vitest";
import { buildArgosAgentChatSystemPrompt, parseArgosAgentChatResponse } from "@argos/shared/lib/argosAgentChat";
import type { ArgosAgentChatContext } from "@argos/shared/lib/argosAgentChat";
import { buildFormFromDefinition, computeAgentProposalChanges } from "./argosAgentChat";

const context: ArgosAgentChatContext = {
  models: [
    {
      providerId: "openai",
      models: [
        { id: "gpt-5", name: "GPT-5", type: "chat" },
        { id: "embed-3", name: "Embed 3", type: "embedding" },
      ],
    },
    {
      providerId: "openrouter",
      models: [{ id: "clef", name: "Clef", type: "decisions" }],
    },
  ],
  mcpServers: [{ id: "github", name: "GitHub", description: "Repositories and issues" }],
  tools: [
    { id: "terminal", group: "Core", description: "Run commands" },
    { id: "read_file", group: "Filesystem", description: "Read files" },
  ],
  agents: [{ id: "argos", name: "Argos", type: "argos" }],
  promptTemplates: [{ name: "Code reviewer" }],
};

describe("buildArgosAgentChatSystemPrompt", () => {
  it("describes every agent setting and includes the live catalog", () => {
    const prompt = buildArgosAgentChatSystemPrompt({
      mode: "create",
      context,
      current: { name: "Builder", config: { systemPrompt: "Be terse" } },
    });
    expect(prompt).toContain("permissionMode");
    expect(prompt).toContain("permissionAutoApproval");
    expect(prompt).toContain("decisionModel");
    expect(prompt).toContain("memoryEmbedding");
    expect(prompt).toContain("enabledMcpServerIds");
    expect(prompt).toContain("disabledAgentTools");
    expect(prompt).toContain("subagents");
    expect(prompt).toContain("autoCompactionTriggerThreshold");
    expect(prompt).toContain("Settings → Triggers");
    expect(prompt).toContain("openai/gpt-5");
    expect(prompt).toContain("github");
    expect(prompt).toContain("terminal");
    expect(prompt).toContain("Be terse");
  });
});

describe("parseArgosAgentChatResponse", () => {
  it("extracts a fenced JSON proposal and sanitizes ids against the catalog", () => {
    const raw = `\`\`\`json
{
  "reply": "Updated the agent.",
  "proposal": {
    "summary": "Give it GitHub and memory",
    "definition": {
      "name": "Reviewer",
      "description": "Reviews PRs",
      "enabled": true,
      "config": {
        "defaultModelPreset": { "providerId": "openai", "modelId": "gpt-5", "temperature": 0.3 },
        "memoryEmbedding": { "providerId": "openai", "modelId": "does-not-exist" },
        "decisionModel": { "providerId": "openrouter", "modelId": "clef" },
        "permissionMode": "default",
        "permissionAutoApproval": true,
        "enabledMcpServerIds": ["github", "unknown-server"],
        "disabledAgentTools": ["terminal", "unknown-tool"],
        "subagents": [
          { "id": "review", "targetType": "agent", "targetAgentId": "argos", "displayName": "Reviewer", "description": "Review" },
          { "id": "bad", "targetType": "agent", "targetAgentId": "missing", "displayName": "Missing", "description": "Nope" },
          { "id": "self", "targetType": "self", "displayName": "Self", "description": "Clone" }
        ],
        "autoCompactionTriggerThreshold": 200,
        "autoCompactionRetainRecentPairs": 0,
        "memoryEnabled": true
      }
    }
  }
}
\`\`\``;
    const result = parseArgosAgentChatResponse(raw, { context, current: null });
    expect(result.reply).toBe("Updated the agent.");
    expect(result.proposal?.summary).toBe("Give it GitHub and memory");
    const config = result.proposal?.definition.config;
    expect(config?.defaultModelPreset).toEqual({ providerId: "openai", modelId: "gpt-5", temperature: 0.3 });
    expect(config?.memoryEmbedding).toBeNull();
    expect(config?.decisionModel).toEqual({ providerId: "openrouter", modelId: "clef" });
    expect(config?.permissionMode).toBe("default");
    expect(config?.permissionAutoApproval).toBe(true);
    expect(config?.enabledMcpServerIds).toEqual(["github"]);
    expect(config?.disabledAgentTools).toEqual(["terminal"]);
    expect(config?.subagents?.map((slot) => slot.id)).toEqual(["review", "self"]);
    expect(config?.autoCompactionTriggerThreshold).toBe(95);
    expect(config?.autoCompactionRetainRecentPairs).toBe(1);
  });

  it("preserves current fields the model omitted in an edit proposal", () => {
    const raw = JSON.stringify({
      reply: "Changed the prompt only.",
      proposal: {
        summary: "New prompt",
        definition: {
          name: "Builder",
          config: { systemPrompt: "New prompt" },
        },
      },
    });
    const result = parseArgosAgentChatResponse(raw, {
      context,
      current: {
        name: "Builder",
        description: "Existing",
        avatar: { kind: "lucide", icon: "code", lightColor: null, darkColor: null },
        config: {
          systemPrompt: "Old prompt",
          defaultModelPreset: { providerId: "openai", modelId: "gpt-5" },
          permissionMode: "default",
        },
      },
    });
    expect(result.proposal?.definition.description).toBe("Existing");
    expect(result.proposal?.definition.avatar).toEqual({
      kind: "lucide",
      icon: "code",
      lightColor: null,
      darkColor: null,
    });
    expect(result.proposal?.definition.config?.systemPrompt).toBe("New prompt");
    expect(result.proposal?.definition.config?.defaultModelPreset).toEqual({
      providerId: "openai",
      modelId: "gpt-5",
    });
    expect(result.proposal?.definition.config?.permissionMode).toBe("default");
  });

  it("falls back to plain text when the model does not return JSON", () => {
    const result = parseArgosAgentChatResponse("What folder should the agent use?", {
      context,
      current: null,
    });
    expect(result).toEqual({ reply: "What folder should the agent use?", proposal: null });
  });
});

describe("computeAgentProposalChanges", () => {
  it("groups model fields and produces line diffs", () => {
    const before = buildFormFromDefinition({
      name: "Builder",
      config: { systemPrompt: "Line one\nLine two", defaultModelPreset: { providerId: "openai", modelId: "gpt-5" } },
    });
    const after = buildFormFromDefinition({
      name: "Builder",
      config: {
        systemPrompt: "Line one\nLine changed",
        defaultModelPreset: { providerId: "openai", modelId: "gpt-4" },
      },
    });
    const changes = computeAgentProposalChanges(before, after, (providerId, modelId) => `${providerId}:${modelId}`);
    expect(changes.map((change) => change.label)).toEqual(["Chat model", "System prompt"]);
    const promptChange = changes.find((change) => change.label === "System prompt");
    expect(promptChange?.lines.filter((line) => line.type === "remove").map((line) => line.text)).toContain("Line two");
    expect(promptChange?.lines.filter((line) => line.type === "add").map((line) => line.text)).toContain(
      "Line changed",
    );
  });
});
