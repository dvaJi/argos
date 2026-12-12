// Reasoning effort for Argos agents: which levels a model offers and its default. Mirrors the
// desktop's `useComposerReasoning` (packages/ui; this app is outside the workspace). ACP agents
// bring their own option instead.
import type { ModelRef } from "./agents";
import type { ArgosClient } from "./argos";

export const EFFORTS = [
  { value: "none", label: "None", detail: "No reasoning" },
  { value: "minimal", label: "Minimal", detail: "Near-instant replies" },
  { value: "low", label: "Low", detail: "Fastest replies" },
  { value: "medium", label: "Medium", detail: "Balanced speed and depth" },
  { value: "high", label: "High", detail: "Thinks deeper" },
  { value: "xhigh", label: "Extra high", detail: "Extended thinking" },
  { value: "max", label: "Max", detail: "Deepest reasoning, slowest" },
] as const;
export type Effort = (typeof EFFORTS)[number]["value"];

/** The levels a model takes, weakest first, and the one it uses when none is picked. */
export type EffortLevels = { levels: Array<Effort>; defaultLevel: Effort };

export type ModelCapabilities = {
  supportsReasoning?: boolean | null;
  reasoningPortrait?: {
    supported?: boolean;
    mode?: string;
    effort?: string;
    effortOptions?: Array<string>;
  } | null;
};

type RouteClient = Pick<ArgosClient, "route">;

const ORDER: Array<Effort> = EFFORTS.map((entry) => entry.value);
const isEffort = (value: unknown): value is Effort => ORDER.includes(value as Effort);
/** For a reasoning model that doesn't list its levels. */
const UNLISTED_LEVELS: Array<Effort> = ["low", "medium", "high", "xhigh", "max"];
/** For a model that only names its default level. */
const COMMON_LEVELS: Array<Effort> = ["minimal", "low", "medium", "high"];

function listedLevels(portrait: ModelCapabilities["reasoningPortrait"]): Array<Effort> {
  // These modes tune reasoning by token budget or a fixed level, not by effort.
  if (!portrait || portrait.mode === "budget" || portrait.mode === "level" || portrait.mode === "fixed") {
    return [];
  }
  const options = portrait.effortOptions?.filter(isEffort) ?? [];
  if (options.length > 0) {
    return options;
  }
  if (portrait.mode === "mixed" || !isEffort(portrait.effort)) {
    return [];
  }
  return COMMON_LEVELS.includes(portrait.effort) ? COMMON_LEVELS : [portrait.effort];
}

/** Null when the model has no reasoning to tune. */
export function effortLevels({ supportsReasoning, reasoningPortrait }: ModelCapabilities): EffortLevels | null {
  const listed = listedLevels(reasoningPortrait);
  const supported = (listed.length > 0 && reasoningPortrait?.supported !== false) || supportsReasoning === true;
  if (!supported) {
    return null;
  }
  const chosen = new Set(listed.length > 0 ? listed : UNLISTED_LEVELS);
  const levels = ORDER.filter((effort) => chosen.has(effort));
  const own = reasoningPortrait?.effort;
  const defaultLevel =
    isEffort(own) && chosen.has(own) ? own : chosen.has("medium") ? "medium" : (levels[0] ?? "medium");
  return { levels, defaultLevel };
}

/** The level in effect: the pick when this model takes it, else the model's default. */
export function activeEffort(levels: EffortLevels, picked: Effort | null): Effort {
  return picked && levels.levels.includes(picked) ? picked : levels.defaultLevel;
}

export function effortLabel(effort: Effort): string {
  return EFFORTS.find((entry) => entry.value === effort)?.label ?? effort;
}

type ListedModel = { id: string; name?: string; reasoning?: boolean };

/**
 * The model as its provider lists it: its name, and a reasoning flag that can be set when the
 * server's capability lookup knows nothing about the model. A custom model's saved settings win
 * over its listing. Null when it isn't listed or the provider can't be read.
 */
async function fetchListedModel(client: RouteClient, { providerId, modelId }: ModelRef): Promise<ListedModel | null> {
  try {
    const { providerModels, customModels } = await client.route<{
      providerModels: Array<ListedModel>;
      customModels: Array<ListedModel>;
    }>("providers.listModels", { providerId });
    const listed = providerModels.find((model) => model.id === modelId);
    const custom = customModels.find((model) => model.id === modelId);
    if (listed || !custom) {
      return listed ?? null;
    }
    const { config } = await client.route<{ config: { isUserDefined?: boolean; reasoning?: boolean } }>(
      "models.getConfig",
      { providerId, modelId },
    );
    return config.isUserDefined ? { ...custom, reasoning: config.reasoning ?? custom.reasoning } : custom;
  } catch (error) {
    console.warn("[chat] fetchListedModel failed", error);
    return null;
  }
}

/** What the composer shows of a model: its name (null when unlisted) and its effort levels. */
export type ModelTraits = { name: string | null; levels: EffortLevels | null };

export async function fetchModelTraits(client: RouteClient, model: ModelRef): Promise<ModelTraits> {
  const [{ capabilities }, listed] = await Promise.all([
    client.route<{ capabilities: ModelCapabilities }>("models.getCapabilities", {
      providerId: model.providerId,
      modelId: model.modelId,
    }),
    fetchListedModel(client, model),
  ]);
  return {
    name: listed?.name?.trim() || null,
    levels: effortLevels(listed?.reasoning === true ? { ...capabilities, supportsReasoning: true } : capabilities),
  };
}

/** The level stored for an open chat; null when it uses the model's default. */
export async function fetchSessionEffort(client: ArgosClient, sessionId: string): Promise<Effort | null> {
  const { settings } = await client.route<{ settings: { reasoningEffort?: string } | null }>(
    "sessions.getGenerationSettings",
    { sessionId },
  );
  return isEffort(settings?.reasoningEffort) ? settings.reasoningEffort : null;
}

export async function setSessionEffort(client: ArgosClient, sessionId: string, effort: Effort): Promise<void> {
  await client.route("sessions.updateGenerationSettings", { sessionId, settings: { reasoningEffort: effort } });
}
