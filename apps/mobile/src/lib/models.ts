// Models a chat can run on.
//   - Argos agents: the models enabled on the server (Settings → Providers on the desktop),
//     grouped by provider. A chat's model changes with sessions.setModel; a new chat is
//     created with one.
//   - ACP agents (Claude Code, Codex, …): the agent's own "model" config option, which
//     exists once the agent session is running.
import type { ArgosClient } from "./argos";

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

export async function fetchModelGroups(client: ArgosClient): Promise<Array<ModelGroup>> {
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

export type AcpModelOption = {
  configId: string;
  current: string;
  choices: Array<{ value: string; label: string; description: string | null }>;
};

export type AcpOption = {
  id: string;
  label: string;
  type: "select" | "boolean";
  category?: string | null;
  currentValue: string | boolean;
  options?: Array<{ value: string; label: string; description?: string | null }>;
};

/** The agent's model option, found the way the desktop does (category, else its id or label). */
export function findAcpModelOption(options: Array<AcpOption>): AcpModelOption | null {
  return findAcpSelectOption(options, "model");
}

/** The agent's select option of this kind ("model", "mode"): its category, else a word in its id or label. */
export function findAcpSelectOption(options: Array<AcpOption>, kind: string): AcpModelOption | null {
  const word = new RegExp(`\\b${kind}s?\\b`);
  const option = options.find((candidate) => {
    if (candidate.type !== "select") {
      return false;
    }
    const text = `${candidate.category ?? ""} ${candidate.id} ${candidate.label}`
      .toLowerCase()
      .replaceAll(/[_-]+/g, " ");
    return candidate.category === kind || word.test(text);
  });
  if (!option?.options?.length) {
    return null;
  }
  return {
    configId: option.id,
    current: String(option.currentValue),
    choices: option.options.map((choice) => ({
      value: choice.value,
      label: choice.label || choice.value,
      description: choice.description?.trim() || null,
    })),
  };
}

export function acpModelLabel(option: AcpModelOption): string {
  return option.choices.find((choice) => choice.value === option.current)?.label ?? option.current;
}

/** The running agent session's config options; empty when it isn't running yet. */
export async function fetchAcpOptions(client: ArgosClient, sessionId: string): Promise<Array<AcpOption>> {
  const { state } = await client.route<{ state: { options: Array<AcpOption> } | null }>(
    "sessions.getAcpSessionConfigOptions",
    { sessionId },
  );
  return state?.options ?? [];
}

/** Sets one of the agent's config options; resolves with all options as they are now. */
export async function setAcpOption(
  client: ArgosClient,
  sessionId: string,
  configId: string,
  value: string,
): Promise<Array<AcpOption>> {
  const { state } = await client.route<{ state: { options: Array<AcpOption> } | null }>(
    "sessions.setAcpSessionConfigOption",
    { sessionId, configId, value },
  );
  return state?.options ?? [];
}

/** The running agent session's model option; null when it has none or isn't running yet. */
export async function fetchAcpModelOption(client: ArgosClient, sessionId: string): Promise<AcpModelOption | null> {
  return findAcpModelOption(await fetchAcpOptions(client, sessionId));
}

export async function setAcpModel(
  client: ArgosClient,
  sessionId: string,
  option: AcpModelOption,
  value: string,
): Promise<AcpModelOption | null> {
  return findAcpModelOption(await setAcpOption(client, sessionId, option.configId, value));
}
