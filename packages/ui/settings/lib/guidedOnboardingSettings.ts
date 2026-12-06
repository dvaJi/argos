import type { GuidedOnboardingState, GuidedOnboardingStepId } from "@argos/shared-contracts/routes";
import { resolveGuidedOnboardingStepTarget } from "@argos/shared/guidedOnboarding";
import { resolveSettingsNavigationPath } from "@argos/shared/settingsNavigation";
import { createOnboardingClient } from "#api/OnboardingClient";
import { persistGuidedOnboardingResumeIntent } from "#/lib/onboardingResume";
import { closeSession } from "#/stores/ui/session";

const resolveGuidedOnboardingResumeStepId = (
  state: GuidedOnboardingState | null | undefined,
): GuidedOnboardingStepId | null => {
  if (state?.status === "active" && state.currentStepId) {
    return state.currentStepId;
  }

  if (state?.status === "completed") {
    return "first-chat";
  }

  return null;
};

/**
 * Settings pages run in two routers: the main window mounts them under
 * `/settings/*`, the legacy standalone settings window at the root (`/mcp`).
 */
export const getSettingsBasePath = (pathname: string): string =>
  pathname === "/settings" || pathname.startsWith("/settings/") ? "/settings" : "";

/**
 * Where "Continue" in a settings-page guide should go next. Returns the path to
 * navigate to, `"stay"` when the next step lives on the current page, or
 * `"chat"` for chat steps / a finished tour.
 */
export function resolveGuidedOnboardingSettingsDestination(options: {
  stepId: GuidedOnboardingStepId | null;
  pathname: string;
  providerId?: string;
}): { kind: "settings"; path: string } | { kind: "stay" } | { kind: "chat" } {
  const target = resolveGuidedOnboardingStepTarget(options.stepId);
  if (target?.surface !== "settings" || !target.routeName) {
    return { kind: "chat" };
  }
  const basePath = getSettingsBasePath(options.pathname);
  const pagePath = `${basePath}${resolveSettingsNavigationPath(target.routeName)}`;
  if (options.pathname === pagePath || options.pathname.startsWith(`${pagePath}/`)) {
    // e.g. select-provider -> provider-api-key: same page, keep the selected provider.
    return { kind: "stay" };
  }
  const params =
    target.routeName === "settings-provider" && options.providerId ? { providerId: options.providerId } : undefined;
  return { kind: "settings", path: `${basePath}${resolveSettingsNavigationPath(target.routeName, params)}` };
}

export async function continueGuidedOnboardingFromSettings(options: {
  state: GuidedOnboardingState | null | undefined;
  /** Navigate the router hosting the settings page to an absolute path. */
  navigate: (to: string) => Promise<void>;
  /** Current pathname of that router. */
  pathname: string;
  providerId?: string;
  windowClient: {
    focusMain?: () => Promise<boolean> | boolean;
  };
}) {
  const { navigate, pathname, providerId, windowClient } = options;
  let { state } = options;
  let stepId = resolveGuidedOnboardingResumeStepId(state);

  if (!stepId) {
    try {
      state = await createOnboardingClient().getState();
      stepId = resolveGuidedOnboardingResumeStepId(state);
    } catch (error) {
      console.warn("[GuidedOnboarding] Failed to refresh state from backend:", error);
    }
  }

  const destination = resolveGuidedOnboardingSettingsDestination({ stepId, pathname, providerId });
  if (destination.kind === "stay") {
    return;
  }
  if (destination.kind === "settings") {
    await navigate(destination.path);
    return;
  }

  // Chat steps (or a finished tour). In the main window the chat is a route
  // away; the standalone settings window hands off to the main window, which
  // resumes the step when it regains focus.
  if (getSettingsBasePath(pathname)) {
    // ChatTabView hydrates from the backend's active session when it mounts
    // and would reopen the old thread over a new-thread request, so close
    // that thread first. closeSession also routes to a new thread.
    await closeSession({ refresh: true });
    await navigate("/chat");
    return;
  }
  if (stepId) {
    persistGuidedOnboardingResumeIntent({
      stepId,
      trigger: "window-focus",
    });
  }
  await windowClient.focusMain?.();
}
