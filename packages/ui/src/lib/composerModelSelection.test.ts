import { afterEach, describe, expect, it, vi } from "vitest";
import { announceComposerModelSelected, COMPOSER_MODEL_SELECTED_EVENT } from "./composerModelSelection";

describe("announceComposerModelSelected", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("announces the picked model on window for listeners such as the Switch Model guide", () => {
    const listener = vi.fn<(event: Event) => void>();
    window.addEventListener(COMPOSER_MODEL_SELECTED_EVENT, listener);
    try {
      announceComposerModelSelected({ providerId: "openai", modelId: "gpt-5" });
    } finally {
      window.removeEventListener(COMPOSER_MODEL_SELECTED_EVENT, listener);
    }
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0].type).toBe(COMPOSER_MODEL_SELECTED_EVENT);
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({ providerId: "openai", modelId: "gpt-5" });
  });

  it("is a no-op without a window", () => {
    vi.stubGlobal("window", undefined);
    expect(() => announceComposerModelSelected({ providerId: "openai", modelId: "gpt-5" })).not.toThrow();
  });
});
