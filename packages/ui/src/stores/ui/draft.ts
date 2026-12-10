import { Store } from "@tanstack/store";
import { useSelector } from "@tanstack/react-store";
import { normalizeImageGenerationOptions } from "@argos/shared/imageGenerationSettings";
import { normalizeVideoGenerationOptions } from "@argos/shared/videoGenerationSettings";
import type { PermissionMode, ServiceTier, SessionGenerationSettings } from "@argos/shared/types/agent-interface";

export interface StartDeeplinkPayload {
  token: number;
  msg: string;
  modelId: string | null;
  systemPrompt: string;
  mentions: Array<string>;
  autoSend: boolean;
}

export const draftStore = new Store({
  providerId: undefined as string | undefined,
  modelId: undefined as string | undefined,
  projectDir: undefined as string | undefined,
  agentId: "argos" as string,
  systemPrompt: undefined as string | undefined,
  temperature: undefined as number | undefined,
  topP: undefined as number | undefined,
  contextLength: undefined as number | undefined,
  maxTokens: undefined as number | undefined,
  timeout: undefined as number | undefined,
  thinkingBudget: undefined as number | undefined,
  reasoningEffort: undefined as SessionGenerationSettings["reasoningEffort"] | undefined,
  reasoningVisibility: undefined as SessionGenerationSettings["reasoningVisibility"] | undefined,
  verbosity: undefined as SessionGenerationSettings["verbosity"] | undefined,
  serviceTier: undefined as ServiceTier | undefined,
  forceInterleavedThinkingCompat: undefined as boolean | undefined,
  imageGeneration: undefined as SessionGenerationSettings["imageGeneration"] | undefined,
  videoGeneration: undefined as SessionGenerationSettings["videoGeneration"] | undefined,
  permissionMode: "default" as PermissionMode,
  planMode: false as boolean,
  manualApproval: false as boolean,
  restricted: false as boolean,
  disabledAgentTools: [] as Array<string>,
  subagentEnabled: false as boolean,
  pendingStartDeeplink: null as StartDeeplinkPayload | null,
  /** Text the next new-thread composer starts with (e.g. an agent triage prompt). */
  pendingComposerSeed: null as string | null,
});

/** Prefill the new-thread composer; picked up when the page mounts or is already open. */
export function seedNewThreadComposer(text: string): void {
  draftStore.setState((s) => ({ ...s, pendingComposerSeed: text }));
}

/** Returns and clears the pending composer seed. */
export function takeNewThreadComposerSeed(): string | null {
  const seed = draftStore.state.pendingComposerSeed;
  if (seed !== null) {
    draftStore.setState((s) => ({ ...s, pendingComposerSeed: null }));
  }
  return seed;
}

function normalizeDraftImageGeneration(
  value: SessionGenerationSettings["imageGeneration"],
): SessionGenerationSettings["imageGeneration"] {
  return normalizeImageGenerationOptions(value);
}

function normalizeDraftVideoGeneration(
  value: SessionGenerationSettings["videoGeneration"],
): SessionGenerationSettings["videoGeneration"] {
  return normalizeVideoGenerationOptions(value);
}

export function toGenerationSettings(): Partial<SessionGenerationSettings> | undefined {
  const s = draftStore.state;
  const settings: Partial<SessionGenerationSettings> = {};

  if (s.systemPrompt !== undefined) {
    settings.systemPrompt = s.systemPrompt;
  }
  if (s.temperature !== undefined) {
    settings.temperature = s.temperature;
  }
  if (s.topP !== undefined) {
    settings.topP = s.topP;
  }
  if (s.contextLength !== undefined) {
    settings.contextLength = s.contextLength;
  }
  if (s.maxTokens !== undefined) {
    settings.maxTokens = s.maxTokens;
  }
  if (s.timeout !== undefined) {
    settings.timeout = s.timeout;
  }
  if (s.thinkingBudget !== undefined) {
    settings.thinkingBudget = s.thinkingBudget;
  }
  if (s.reasoningEffort !== undefined) {
    settings.reasoningEffort = s.reasoningEffort;
  }
  if (s.reasoningVisibility !== undefined) {
    settings.reasoningVisibility = s.reasoningVisibility;
  }
  if (s.verbosity !== undefined) {
    settings.verbosity = s.verbosity;
  }
  if (s.serviceTier !== undefined) {
    settings.serviceTier = s.serviceTier;
  }
  if (s.forceInterleavedThinkingCompat !== undefined) {
    settings.forceInterleavedThinkingCompat = s.forceInterleavedThinkingCompat;
  }
  const normalizedImageGeneration = normalizeDraftImageGeneration(s.imageGeneration);
  if (normalizedImageGeneration !== undefined) {
    settings.imageGeneration = normalizedImageGeneration;
  }
  const normalizedVideoGeneration = normalizeDraftVideoGeneration(s.videoGeneration);
  if (normalizedVideoGeneration !== undefined) {
    settings.videoGeneration = normalizedVideoGeneration;
  }

  return Object.keys(settings).length > 0 ? settings : undefined;
}

export function useDraftStore() {
  return useSelector(draftStore);
}
