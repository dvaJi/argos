// Models a chat can run on.
//   - Argos agents: the models enabled on the server (Settings → Providers on the desktop),
//     grouped by provider. A chat's model changes with sessions.setModel; a new chat is
//     created with one.
//   - ACP agents (Claude Code, Codex, …): the agent's own "model" config option, which
//     exists once the agent session is running.
import type { ArgosClient } from "./argos";

type RouteClient = Pick<ArgosClient, "route">;

export type ModelChoice = { providerId: string; modelId: string; name: string };
export type ModelGroup = { providerId: string; providerName: string; models: Array<ModelChoice> };

type ProviderSummary = { id: string; name: string; enable: boolean };
type RawModel = { id: string; name?: string; type?: string };
type ProviderModels = { providerModels: Array<RawModel>; customModels: Array<RawModel> };
type StatusEntry = { providerId: string; modelId: string; enabled: boolean };

/**
 * Enabled providers' enabled chat models, in provider order. Matches the desktop picker:
 * a stored model counts only once switched on; a custom model counts until switched off.
 */
export function buildModelGroups(
  providers: Array<ProviderSummary>,
  statuses: Array<StatusEntry>,
  modelsByProvider: Map<string, ProviderModels>,
): Array<ModelGroup> {
  const enabled = new Map(statuses.map((entry) => [`${entry.providerId}\u0000${entry.modelId}`, entry.enabled]));
  return providers.flatMap((provider) => {
    const lists = modelsByProvider.get(provider.id);
    if (!provider.enable || provider.id === "acp" || !lists) {
      return [];
    }
    const seen = new Set<string>();
    const models = [
      ...lists.providerModels.map((model) => ({ model, custom: false })),
      ...lists.customModels.map((model) => ({ model, custom: true })),
    ].flatMap(({ model, custom }): Array<ModelChoice> => {
      const isChat = model.type === undefined || model.type === "chat";
      const on = enabled.get(`${provider.id}\u0000${model.id}`) ?? custom;
      if (!isChat || !on || seen.has(model.id)) {
        return [];
      }
      seen.add(model.id);
      return [{ providerId: provider.id, modelId: model.id, name: model.name?.trim() || model.id }];
    });
    return models.length > 0 ? [{ providerId: provider.id, providerName: provider.name, models }] : [];
  });
}

/** Keeps groups and models whose name, id or provider contains `query`. */
export function filterModelGroups(groups: Array<ModelGroup>, query: string): Array<ModelGroup> {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return groups;
  }
  return groups.flatMap((group) => {
    if (group.providerName.toLowerCase().includes(needle)) {
      return [group];
    }
    const models = group.models.filter(
      (model) => model.name.toLowerCase().includes(needle) || model.modelId.toLowerCase().includes(needle),
    );
    return models.length > 0 ? [{ ...group, models }] : [];
  });
}

export async function fetchModelGroups(client: RouteClient): Promise<Array<ModelGroup>> {
  const [{ providers }, { entries }] = await Promise.all([
    client.route<{ providers: Array<ProviderSummary> }>("providers.listSummaries", {}),
    client.route<{ entries: Array<StatusEntry> }>("models.statusSnapshot", {}),
  ]);
  const active = providers.filter((provider) => provider.enable && provider.id !== "acp");
  // One provider failing (bad key, offline API) shouldn't hide the others.
  const lists = await Promise.allSettled(
    active.map((provider) => client.route<ProviderModels>("providers.listModels", { providerId: provider.id })),
  );
  const modelsByProvider = new Map<string, ProviderModels>();
  lists.forEach((result, index) => {
    const provider = active[index];
    if (result.status === "fulfilled" && provider) {
      modelsByProvider.set(provider.id, result.value);
    }
  });
  return buildModelGroups(active, entries, modelsByProvider);
}

export async function setSessionModel(client: ArgosClient, sessionId: string, model: ModelChoice): Promise<void> {
  await client.route("sessions.setModel", { sessionId, providerId: model.providerId, modelId: model.modelId });
}

// ACP agents.

export type AcpOption = {
  id: string;
  label: string;
  type: "select" | "boolean";
  category?: string | null;
  currentValue: string | boolean;
  options?: Array<{ value: string; label: string; description?: string | null }>;
};

/** What an option controls, for its place and icon (the desktop's `acpOptionKind.ts`). */
export type AcpOptionKind = "model" | "reasoning" | "mode" | "collaboration" | "other";
const KIND_ORDER: Array<AcpOptionKind> = ["model", "reasoning", "mode", "collaboration", "other"];

export function acpOptionKind({ category, id, label }: Pick<AcpOption, "category" | "id" | "label">): AcpOptionKind {
  const text = `${category ?? ""} ${id} ${label}`.toLowerCase().replaceAll(/[_-]+/g, " ");
  if (category === "model" || /\bmodels?\b/.test(text)) {
    return "model";
  }
  if (category === "thought_level" || /reason|effort|thought|thinking/.test(text)) {
    return "reasoning";
  }
  // Before "mode": "collaboration mode" also contains "mode".
  if (/collab/.test(text)) {
    return "collaboration";
  }
  if (category === "mode" || /permission|approval|access|sandbox|\bmode\b/.test(text)) {
    return "mode";
  }
  return "other";
}

/** Options the phone can show, model first; the agent's order is kept within a kind. */
export function sortAcpOptions(options: Array<AcpOption>): Array<AcpOption> {
  return options
    .filter((option) => option.type === "boolean" || (option.options?.length ?? 0) > 0)
    .sort((a, b) => KIND_ORDER.indexOf(acpOptionKind(a)) - KIND_ORDER.indexOf(acpOptionKind(b)));
}

/** The agent's model option, when it has one. */
export function findAcpModelOption(options: Array<AcpOption>): AcpOption | null {
  return (
    sortAcpOptions(options).find((option) => option.type === "select" && acpOptionKind(option) === "model") ?? null
  );
}

/** What the option is set to, for its chip. */
export function acpOptionValue(option: AcpOption): string {
  if (option.type === "boolean") {
    return `${option.label}: ${option.currentValue === true ? "On" : "Off"}`;
  }
  const choice = option.options?.find((entry) => entry.value === option.currentValue);
  return choice?.label || String(option.currentValue);
}

/** The running agent session's config options; empty when it isn't running yet. */
export async function fetchAcpOptions(client: RouteClient, sessionId: string): Promise<Array<AcpOption>> {
  const { state } = await client.route<{ state: { options: Array<AcpOption> } | null }>(
    "sessions.getAcpSessionConfigOptions",
    { sessionId },
  );
  return state?.options ?? [];
}

/** Sets one of the agent's config options; resolves with all options as they are now. */
export async function setAcpOption(
  client: RouteClient,
  sessionId: string,
  configId: string,
  value: string | boolean,
): Promise<Array<AcpOption>> {
  const { state } = await client.route<{ state: { options: Array<AcpOption> } | null }>(
    "sessions.setAcpSessionConfigOption",
    { sessionId, configId, value },
  );
  return state?.options ?? [];
}

/**
 * Sets a session's options to the values another one has, model first since the others can
 * depend on it. An option or value this session doesn't offer is left alone.
 */
export async function copyAcpOptions(client: RouteClient, fromSessionId: string, toSessionId: string): Promise<void> {
  const wanted = sortAcpOptions(await fetchAcpOptions(client, fromSessionId));
  let options = await fetchAcpOptions(client, toSessionId);
  for (const { id, currentValue } of wanted) {
    const option = options.find((entry) => entry.id === id);
    const offered = option?.type === "boolean" || option?.options?.some((entry) => entry.value === currentValue);
    if (option && offered && option.currentValue !== currentValue) {
      options = await setAcpOption(client, toSessionId, id, currentValue);
    }
  }
}
