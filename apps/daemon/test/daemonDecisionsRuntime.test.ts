import { describe, expect, it, vi } from "bun:test";
import type { MCPToolCall } from "@argos/shared/types/core/mcp";
import { DECIDE_TOOL_DEFINITION, DECIDE_TOOL_NAME, formatDecisions, parseDecideInput } from "../src/host/decideTool";
import { DaemonDecisionsRuntime } from "../src/host/daemonDecisionsRuntime";

const makeCall = (args: unknown): MCPToolCall => ({
  id: "call-1",
  type: "function",
  function: { name: DECIDE_TOOL_NAME, arguments: typeof args === "string" ? args : JSON.stringify(args) },
  conversationId: "session-1",
});

const okState = { state: "A failing CI log excerpt.", questions: { fixable: { type: "noul" } } };

const harness = (options: { decisionModel?: unknown; providers?: Array<unknown>; fetchImpl?: any } = {}) => {
  const runtime = new DaemonDecisionsRuntime({
    configPresenter: {
      resolveArgosAgentConfig: async () => ({ decisionModel: options.decisionModel ?? null }),
      getProviders: () => options.providers ?? [],
    },
    sessionRepository: { get: async () => ({ agentId: "argos" }) },
    ...(options.fetchImpl && { fetchImpl: options.fetchImpl }),
  });
  return runtime;
};

describe("parseDecideInput", () => {
  it("accepts a noul question with criteria and an object state", () => {
    const parsed = parseDecideInput({
      state: { branch: "fix/x", log: "…" },
      questions: {
        fixable: { type: "noul", criteria: { true: "our change broke it", false: "not ours or unfixable" } },
      },
    });
    expect(parsed.ok).toBe(true);
  });

  it("rejects a choice question without criteria", () => {
    const parsed = parseDecideInput({ state: "s", questions: { cause: { type: "choice" } } });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain("choice");
  });

  it("rejects a choice question with a single option", () => {
    const parsed = parseDecideInput({
      state: "s",
      questions: { cause: { type: "choice", criteria: { only: "the only one" } } },
    });
    expect(parsed.ok).toBe(false);
  });

  it("rejects a score question with fewer than two levels", () => {
    const parsed = parseDecideInput({ state: "s", questions: { severity: { type: "score", criteria: ["low"] } } });
    expect(parsed.ok).toBe(false);
  });

  it("rejects more than the question cap", () => {
    const questions: Record<string, unknown> = {};
    for (let index = 0; index < 9; index += 1) questions[`q${index}`] = { type: "noul" };
    const parsed = parseDecideInput({ state: "s", questions });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain("at most");
  });

  it("rejects an oversized string state", () => {
    const parsed = parseDecideInput({ state: "x".repeat(20_001), questions: { q: { type: "noul" } } });
    expect(parsed.ok).toBe(false);
  });
});

describe("DaemonDecisionsRuntime", () => {
  it("throws a helpful error when the agent has no decision model", async () => {
    const runtime = harness({ decisionModel: null });
    await expect(runtime.callDecideTool(makeCall(okState))).rejects.toThrow("not configured");
  });

  it("throws when the provider is not the OpenRouter decisions host", async () => {
    const runtime = harness({
      decisionModel: { providerId: "openrouter", modelId: "cloudflare/clef-2" },
      providers: [{ id: "openrouter", apiKey: "k", baseUrl: "https://proxy.example/v1", enable: true }],
    });
    await expect(runtime.callDecideTool(makeCall(okState))).rejects.toThrow("OpenRouter decisions endpoint");
  });

  it("forwards the agent's model and formats noul answers with probabilities", async () => {
    let captured: { url: string; body: any } | null = null;
    const fetchImpl = vi.fn(async (url: any, init: any) => {
      captured = { url: String(url), body: JSON.parse(init.body) };
      return new Response(
        JSON.stringify({
          id: "resp-1",
          model: "cloudflare/clef-2",
          answers: { fixable: { type: "noul", noul: 0.92, confidence: 0.8 } },
          usage: { input_tokens: 120, output_tokens: 4 },
        }),
        { status: 200 },
      );
    });
    const runtime = harness({
      decisionModel: { providerId: "openrouter", modelId: "cloudflare/clef-2" },
      providers: [{ id: "openrouter", apiKey: "k", baseUrl: "https://openrouter.ai/api/v1", enable: true }],
      fetchImpl,
    });
    const response = await runtime.callDecideTool(makeCall(okState));
    const text = (response.content[0] as { type: string; text: string }).text;
    expect(text).toContain("cloudflare/clef-2");
    expect(text).toContain("true — probability 0.92");
    expect(text).toContain("120 in / 4 out tokens");
    expect(captured!.body.model).toBe("cloudflare/clef-2");
    expect(captured!.body.state).toBe("A failing CI log excerpt.");
    expect(captured!.body.questions.fixable.type).toBe("noul");
  });

  it("reports a refusal as a normal answer", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: "resp-2",
            model: "cloudflare/clef-2",
            answers: { fixable: { type: "refusal" } },
            usage: { inputTokens: 10, outputTokens: 1 },
          }),
          { status: 200 },
        ),
    );
    const runtime = harness({
      decisionModel: { providerId: "openrouter", modelId: "cloudflare/clef-2" },
      providers: [{ id: "openrouter", apiKey: "k", baseUrl: "https://openrouter.ai/api/v1" }],
      fetchImpl,
    });
    const response = await runtime.callDecideTool(makeCall(okState));
    const text = (response.content[0] as { type: string; text: string }).text;
    expect(text).toContain("refused to answer");
  });

  it("returns input problems as text so the agent can correct them", async () => {
    const runtime = harness({
      decisionModel: { providerId: "openrouter", modelId: "cloudflare/clef-2" },
      providers: [{ id: "openrouter", apiKey: "k", baseUrl: "https://openrouter.ai/api/v1" }],
    });
    const response = await runtime.callDecideTool(makeCall({ state: "s", questions: {} }));
    const text = (response.content[0] as { type: string; text: string }).text;
    expect(text).toContain("at least one question");
  });
});

describe("formatDecisions", () => {
  it("renders choice answers with top probabilities", () => {
    const text = formatDecisions("cloudflare/clef-2", {
      id: "r",
      model: "cloudflare/clef-2",
      answers: {
        cause: {
          type: "choice",
          choice: "flaky",
          probabilities: { flaky: 0.7, regression: 0.2, external: 0.1 },
          confidence: 0.9,
        },
      },
      usage: { inputTokens: 5, outputTokens: 1, cost: 0.0001 },
    });
    expect(text).toContain('"flaky"');
    expect(text).toContain("regression 0.20");
    expect(text).toContain("0.0001 credits");
  });
});

describe("DECIDE_TOOL_DEFINITION", () => {
  it("declares the tool for the argos-decisions server", () => {
    expect(DECIDE_TOOL_DEFINITION.function.name).toBe("argos_decide");
    expect(DECIDE_TOOL_DEFINITION.server.name).toBe("argos-decisions");
    expect(DECIDE_TOOL_DEFINITION.source).toBe("agent");
  });
});
