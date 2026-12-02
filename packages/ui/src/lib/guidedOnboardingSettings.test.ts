import { beforeEach, describe, expect, it, vi } from "vitest";

// The chat's Continue has to close the active thread before navigating:
// ChatTabView hydrates from the backend's active session when it mounts and
// would reopen that thread over a plain new-thread request.
const closeSession = vi.fn<(options?: { refresh?: boolean }) => Promise<void>>(async () => {});
vi.mock("#/stores/ui/session", () => ({ closeSession }));
vi.mock("#/stores/ui/pageRouter", () => ({ goToNewThread: vi.fn<() => void>() }));
vi.mock("#api/OnboardingClient", () => ({
  createOnboardingClient: () => ({ getState: vi.fn<() => Promise<null>>(async () => null) }),
}));

const { continueGuidedOnboardingFromSettings, getSettingsBasePath, resolveGuidedOnboardingSettingsDestination } =
  await import("../../settings/lib/guidedOnboardingSettings");

describe("guided onboarding from settings", () => {
  beforeEach(() => {
    closeSession.mockClear();
  });

  it("detects the settings router base path", () => {
    expect(getSettingsBasePath("/settings/mcp")).toBe("/settings");
    expect(getSettingsBasePath("/settings")).toBe("/settings");
    expect(getSettingsBasePath("/mcp")).toBe("");
    expect(getSettingsBasePath("/settingsx")).toBe("");
  });

  it.each([
    // [next step, current page, expected destination]
    ["provider-api-key", "/settings/provider/openai", { kind: "stay" }],
    ["provider-model", "/settings/provider/openai", { kind: "stay" }],
    ["select-provider", "/settings/provider", { kind: "stay" }],
    ["mcp", "/settings/provider/openai", { kind: "settings", path: "/settings/mcp" }],
    ["skills", "/settings/mcp", { kind: "settings", path: "/settings/skills" }],
    ["mcp", "/settings/skills", { kind: "settings", path: "/settings/mcp" }],
    ["provider-model", "/settings/mcp", { kind: "settings", path: "/settings/provider" }],
    ["switch-agent", "/settings/skills", { kind: "chat" }],
    ["switch-model", "/settings/skills", { kind: "chat" }],
    ["first-chat", "/settings/mcp", { kind: "chat" }],
    // Legacy standalone settings window: routes live at the root.
    ["mcp", "/provider/openai", { kind: "settings", path: "/mcp" }],
    ["skills", "/mcp", { kind: "settings", path: "/skills" }],
    ["provider-api-key", "/provider/openai", { kind: "stay" }],
  ] as const)("step %s from %s", (stepId, pathname, expected) => {
    expect(resolveGuidedOnboardingSettingsDestination({ stepId, pathname })).toEqual(expected);
  });

  it("keeps the selected provider when returning to the provider page", () => {
    expect(
      resolveGuidedOnboardingSettingsDestination({
        stepId: "provider-model",
        pathname: "/settings/mcp",
        providerId: "openrouter",
      }),
    ).toEqual({ kind: "settings", path: "/settings/provider/openrouter" });
  });

  it("goes to the chat when the tour is finished in the main window", async () => {
    const navigate = vi.fn<(to: string) => Promise<void>>(async () => {});
    const focusMain = vi.fn<() => boolean>(() => true);
    await continueGuidedOnboardingFromSettings({
      state: { status: "completed", currentStepId: null, steps: [] } as any,
      navigate,
      pathname: "/settings/skills",
      windowClient: { focusMain },
    });
    expect(closeSession).toHaveBeenCalledWith({ refresh: true });
    expect(navigate).toHaveBeenCalledWith("/chat");
    expect(focusMain).not.toHaveBeenCalled();
  });

  it("closes the active thread before the chat route mounts", async () => {
    const navigate = vi.fn<(to: string) => Promise<void>>(async () => {});
    await continueGuidedOnboardingFromSettings({
      state: { status: "active", currentStepId: "first-chat", steps: [] } as any,
      navigate,
      pathname: "/settings/mcp",
      windowClient: {},
    });
    expect(closeSession).toHaveBeenCalledWith({ refresh: true });
    expect(navigate).toHaveBeenCalledWith("/chat");
    // Closing first is what makes it race-free: whatever ChatTabView's
    // hydration reads, there is no active thread left to reopen.
    expect(closeSession.mock.invocationCallOrder[0]).toBeLessThan(navigate.mock.invocationCallOrder[0]);
  });

  it("hands chat steps to the main window from the standalone settings window", async () => {
    const navigate = vi.fn<(to: string) => Promise<void>>(async () => {});
    const focusMain = vi.fn<() => boolean>(() => true);
    await continueGuidedOnboardingFromSettings({
      state: { status: "active", currentStepId: "switch-agent", steps: [] } as any,
      navigate,
      pathname: "/skills",
      windowClient: { focusMain },
    });
    expect(navigate).not.toHaveBeenCalled();
    expect(focusMain).toHaveBeenCalled();
  });
});
