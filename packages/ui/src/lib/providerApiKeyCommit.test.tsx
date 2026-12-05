import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LLM_PROVIDER } from "@argos/shared/presenter";

// Enter (or blur) saves the API key. A failed save must stay retryable with
// the same input, and a successful one must not be saved twice.

const mocks = vi.hoisted(() => ({
  toast: vi.fn<(options: Record<string, unknown>) => void>(),
  refreshProviderModels: vi.fn<() => Promise<boolean>>(async () => true),
  refreshModels: vi.fn<() => Promise<unknown>>(async () => ({})),
}));

vi.mock("#api/ProviderClient", () => ({
  createProviderClient: () => ({ getKeyStatus: async () => ({}), refreshModels: mocks.refreshModels }),
}));
vi.mock("#/components/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("#/stores/modelStore", () => ({ refreshProviderModels: mocks.refreshProviderModels }));
vi.mock("#/stores/modelCheck", () => ({
  useModelCheckStore: () => ({ openDialog: vi.fn<(providerId: string) => void>() }),
}));
vi.mock("#settings/components/GitHubCopilotOAuth", () => ({ default: () => null }));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

const provider = unsafeCoerce<LLM_PROVIDER>({
  id: "openai",
  name: "OpenAI",
  apiKey: "old-key",
  enable: true,
  baseUrl: "",
});

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await act(async () => await Promise.resolve());
  }
};

const typeInto = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

const pressEnter = (input: HTMLInputElement) => {
  input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
};

describe("ProviderApiConfig API key commit", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let input: HTMLInputElement;

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    mocks.toast.mockReset();
    mocks.refreshProviderModels.mockClear();
    mocks.refreshModels.mockClear();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const render = async (onApiKeyChange: (value: string) => Promise<void>) => {
    const { default: ProviderApiConfig } = await import("#settings/components/ProviderApiConfig");
    root = createRoot(container);
    await act(async () => root.render(<ProviderApiConfig provider={provider} onApiKeyChange={onApiKeyChange} />));
    input = container.querySelector<HTMLInputElement>('input[data-testid="provider-api-key-input"]')!;
  };

  it("retries a failed save when Enter is pressed again with the same key", async () => {
    const onApiKeyChange = vi
      .fn<(value: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("config directory is read-only"))
      .mockResolvedValue(undefined);
    await render(onApiKeyChange);

    await act(async () => {
      typeInto(input, "new-key");
      pressEnter(input);
    });
    await flush();
    expect(onApiKeyChange).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Failed to save API key",
        description: "config directory is read-only",
        variant: "destructive",
      }),
    );
    expect(mocks.refreshModels).not.toHaveBeenCalled();

    await act(async () => pressEnter(input));
    await flush();
    expect(onApiKeyChange).toHaveBeenCalledTimes(2);
    expect(onApiKeyChange).toHaveBeenLastCalledWith("new-key");
    // A save that went through refreshes the models exactly once.
    expect(mocks.refreshModels).toHaveBeenCalledTimes(1);
    expect(mocks.refreshProviderModels).toHaveBeenCalledWith("openai");

    // The key is saved now, so pressing Enter again does nothing.
    await act(async () => pressEnter(input));
    await flush();
    expect(onApiKeyChange).toHaveBeenCalledTimes(2);
    expect(mocks.refreshModels).toHaveBeenCalledTimes(1);
  });
});
