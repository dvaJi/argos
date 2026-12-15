import { describe, expect, it, vi } from "bun:test";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { configGeneratePromptTemplateRoute } from "@argos/shared-contracts/routes";
import { createDaemonDispatcher } from "../src/dispatch/daemonDispatcher";

type DispatcherArgs = Parameters<typeof createDaemonDispatcher>;

describe("config.generatePromptTemplate route", () => {
  it("uses the default model and returns a parsed template", async () => {
    const generateCompletion = vi.fn(async () =>
      JSON.stringify({
        name: "Code Reviewer",
        description: "Review a patch for defects",
        category: "Engineering",
        tags: ["review", "Review"],
        content: "Review {{diff}} and list issues.",
        parameters: [{ name: "diff", description: "Patch to review", required: true }],
      }),
    );
    const dispatcher = createDaemonDispatcher(
      unsafeCoerce<DispatcherArgs[0]>({
        getDefaultModel: vi.fn(() => ({ providerId: "provider-1", modelId: "model-1" })),
        getDefaultProjectPath: vi.fn(() => "/tmp/project"),
      }),
      unsafeCoerce<DispatcherArgs[1]>(undefined),
      unsafeCoerce<DispatcherArgs[2]>({}),
      unsafeCoerce<DispatcherArgs[3]>({ generateCompletion }),
    );

    const result = await dispatcher(configGeneratePromptTemplateRoute.name, { intent: "review code" });

    expect(result).toEqual({
      template: {
        name: "Code Reviewer",
        description: "Review a patch for defects",
        category: "Engineering",
        tags: ["review"],
        content: "Review {{diff}} and list issues.",
        parameters: [{ name: "diff", description: "Patch to review", required: true }],
      },
    });
    expect(generateCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: "provider-1",
        modelId: "model-1",
        messages: expect.arrayContaining([
          expect.objectContaining({ role: "system" }),
          expect.objectContaining({ role: "user", content: expect.stringContaining("review code") }),
        ]),
      }),
    );
  });

  it("fails clearly when no default model is configured", async () => {
    const dispatcher = createDaemonDispatcher(
      unsafeCoerce<DispatcherArgs[0]>({
        getDefaultModel: vi.fn(() => undefined),
        getDefaultProjectPath: vi.fn(() => "/tmp/project"),
      }),
      unsafeCoerce<DispatcherArgs[1]>(undefined),
      unsafeCoerce<DispatcherArgs[2]>({}),
      unsafeCoerce<DispatcherArgs[3]>({ generateCompletion: vi.fn() }),
    );

    await expect(dispatcher(configGeneratePromptTemplateRoute.name, { intent: "review code" })).rejects.toThrow(
      "No default model configured",
    );
  });
});
