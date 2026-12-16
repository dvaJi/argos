import { describe, expect, it, vi } from "bun:test";
import { configChatArgosAgentRoute } from "@argos/shared-contracts/routes";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { createDaemonDispatcher } from "../src/dispatch/daemonDispatcher";

const port = <T>(value: unknown): T => unsafeCoerce<T>(value);

describe("config.chatArgosAgent", () => {
  it("builds a settings-aware prompt, calls the selected model, and returns a sanitized proposal", async () => {
    const generateCompletion = vi.fn(async () =>
      JSON.stringify({
        reply: "I added memory and a GitHub allowlist.",
        proposal: {
          summary: "Configure memory and GitHub access",
          definition: {
            name: "Reviewer",
            description: "Reviews pull requests",
            enabled: true,
            config: {
              systemPrompt: "Review carefully.",
              memoryEnabled: true,
              memoryEmbedding: { providerId: "openai", modelId: "embed-3" },
              enabledMcpServerIds: ["github", "invented"],
              disabledAgentTools: ["terminal"],
              permissionMode: "default",
            },
          },
        },
      }),
    );
    const dispatcher = createDaemonDispatcher(
      port({}),
      port(undefined),
      port(undefined),
      port({ generateCompletion }),
      port(undefined),
      port(undefined),
      port(undefined),
      port(undefined),
      port(undefined),
      port(undefined),
      port(undefined),
      port(undefined),
      port({}),
      port(undefined),
    );

    const input = {
      mode: "create" as const,
      messages: [{ role: "user" as const, content: "Create a reviewer with memory" }],
      current: null,
      context: {
        models: [
          {
            providerId: "openai",
            models: [
              { id: "gpt-5", name: "GPT-5", type: "chat" },
              { id: "embed-3", name: "Embed 3", type: "embedding" },
            ],
          },
        ],
        mcpServers: [{ id: "github", name: "GitHub" }],
        tools: [{ id: "terminal", group: "Core" }],
        agents: [{ id: "argos", name: "Argos", type: "argos" }],
      },
      providerId: "openai",
      modelId: "gpt-5",
    };

    const output = (await dispatcher(port(configChatArgosAgentRoute.name), input)) as {
      reply: string;
      proposal: { definition: { config: Record<string, unknown> } } | null;
    };

    expect(generateCompletion).toHaveBeenCalledTimes(1);
    const completionInput = generateCompletion.mock.calls[0]?.[0] as {
      providerId: string;
      modelId: string;
      messages: Array<{ role: string; content: string }>;
    };
    expect(completionInput.providerId).toBe("openai");
    expect(completionInput.modelId).toBe("gpt-5");
    expect(completionInput.messages[0]?.content).toContain("permissionAutoApproval");
    expect(completionInput.messages[0]?.content).toContain("openai/embed-3");
    expect(completionInput.messages[1]).toEqual({ role: "user", content: "Create a reviewer with memory" });

    expect(output.reply).toBe("I added memory and a GitHub allowlist.");
    expect(output.proposal?.definition.config.memoryEmbedding).toEqual({
      providerId: "openai",
      modelId: "embed-3",
    });
    expect(output.proposal?.definition.config.enabledMcpServerIds).toEqual(["github"]);
    expect(output.proposal?.definition.config.permissionMode).toBe("default");
  });

  it("rejects an empty catalog-free request when no model can be resolved", async () => {
    const dispatcher = createDaemonDispatcher(
      port({}),
      port(undefined),
      port(undefined),
      port({ generateCompletion: vi.fn() }),
      port(undefined),
      port(undefined),
      port(undefined),
      port(undefined),
      port(undefined),
      port(undefined),
      port(undefined),
      port(undefined),
      port({}),
      port(undefined),
    );
    await expect(
      dispatcher(port(configChatArgosAgentRoute.name), {
        messages: [{ role: "user", content: "Create an agent" }],
        context: { models: [], mcpServers: [], tools: [], agents: [] },
      }),
    ).rejects.toThrow("Choose a chat model");
  });
});
