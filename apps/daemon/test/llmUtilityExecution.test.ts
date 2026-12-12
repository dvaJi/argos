import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { LlmUtilityExecution } from "../src/host/llmUtilityExecution";

type ConfigPresenter = ConstructorParameters<typeof LlmUtilityExecution>[0];

describe("LlmUtilityExecution.generateCompletion", () => {
  let server: ReturnType<typeof Bun.serve> | undefined;
  const previousFetch = globalThis.fetch;
  beforeEach(() => {
    // The Bun suite shares globals with tests that mock fetch.
    globalThis.fetch = Bun.fetch;
  });
  afterEach(async () => {
    globalThis.fetch = previousFetch;
    await server?.stop(true);
  });

  it("sends system messages to the provider instead of failing on them", async () => {
    let received: { messages?: Array<{ role: string; content: unknown }> } = {};
    server = Bun.serve({
      port: 0,
      async fetch(request) {
        received = (await request.json()) as typeof received;
        return Response.json({
          id: "1",
          object: "chat.completion",
          created: 1,
          model: "m1",
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "A title" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        });
      },
    });
    const provider = {
      id: "fake",
      name: "Fake",
      apiType: "openai-completions",
      apiKey: "key",
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      enable: true,
    };
    const execution = new LlmUtilityExecution(unsafeCoerce<ConfigPresenter>({ getProviders: () => [provider] }));

    const text = await execution.generateCompletion({
      providerId: "fake",
      modelId: "m1",
      messages: [
        { role: "system", content: "Write a title." },
        { role: "user", content: "hello" },
      ],
    });

    expect(text).toBe("A title");
    expect(received.messages?.map((message) => message.role)).toEqual(["system", "user"]);
  });
});
