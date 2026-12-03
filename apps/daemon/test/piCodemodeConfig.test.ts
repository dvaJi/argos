import { describe, expect, it } from "bun:test";
import { codemodeConfig } from "../src/host/pi-provider-execution";

type Provider = { id: string; enable: boolean; apiKey?: string; oauthToken?: string };

function presenter(enabled: unknown, providers: Provider[]) {
  return {
    getSetting: (key: string) => (key === "pi_enable_codemode" ? enabled : undefined),
    getProviders: () => providers,
  } as never;
}

describe("codemodeConfig", () => {
  it("is off unless the setting is exactly true", () => {
    expect(codemodeConfig(presenter(undefined, []))).toBeUndefined();
    expect(codemodeConfig(presenter("true", []))).toBeUndefined();
    expect(codemodeConfig(presenter(false, []))).toBeUndefined();
  });

  it("passes keys only for enabled providers pi can use for decision and image models", () => {
    const config = codemodeConfig(
      presenter(true, [
        { id: "openrouter", enable: true, apiKey: "or-key" },
        { id: "openai", enable: false, apiKey: "oa-key" },
        { id: "github-copilot", enable: true, oauthToken: "gh-token" },
        { id: "vercel-ai-gateway", enable: true, apiKey: "" },
        { id: "anthropic", enable: true, apiKey: "an-key" },
      ]),
    );
    expect(config).toEqual({
      providers: [
        { id: "openrouter", apiKey: "or-key" },
        { id: "github-copilot", apiKey: "gh-token" },
      ],
    });
  });

  it("enables codemode with no extra providers when none match", () => {
    expect(codemodeConfig(presenter(true, [{ id: "anthropic", enable: true, apiKey: "k" }]))).toEqual({
      providers: [],
    });
  });
});
