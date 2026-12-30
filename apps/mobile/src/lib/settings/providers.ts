// Model providers on the server: keys, addresses and which models chats can use.
import type { RouteClient } from "./shared";
import { SLOW_MS } from "./shared";

type RawProvider = {
  id: string;
  name: string;
  apiType: string;
  apiKey?: string;
  baseUrl?: string;
  enable: boolean;
  custom?: boolean;
  websites?: { apiKey?: string };
};

/** Never holds the key itself, only whether there is one. */
export type Provider = {
  id: string;
  name: string;
  apiType: string;
  baseUrl: string;
  enabled: boolean;
  custom: boolean;
  hasKey: boolean;
  /** Where to get a key. */
  keyUrl: string | null;
  /** Signs in with an account or several credentials, which only the desktop can set up. */
  desktopSetup: boolean;
  /** Runs on your own machine, so it needs no key. */
  local: boolean;
};

export type ProviderModel = { id: string; name: string; enabled: boolean; custom: boolean };
export type ProviderPatch = { enable?: boolean; apiKey?: string; baseUrl?: string };

const DESKTOP_SETUP = new Set(["vertex", "aws-bedrock", "github-copilot"]);

/** Run on your own machine: they work without a key (Magpie even ships with a stand-in one). */
const LOCAL = new Set(["ollama", "lmstudio", "litellm", "magpie"]);

/** API formats for a provider added by hand, as on the desktop. */
export const API_TYPES = [
  { value: "openai-completions", label: "OpenAI Completions" },
  { value: "openai", label: "OpenAI Responses" },
  { value: "anthropic", label: "Anthropic" },
  { value: "gemini", label: "Gemini" },
  { value: "mistral", label: "Mistral" },
  { value: "ollama", label: "Ollama" },
] as const;

export function toProvider(raw: RawProvider): Provider {
  return {
    id: raw.id,
    name: raw.name,
    apiType: raw.apiType,
    baseUrl: raw.baseUrl ?? "",
    enabled: raw.enable,
    custom: raw.custom === true,
    hasKey: Boolean(raw.apiKey?.trim()),
    keyUrl: raw.websites?.apiKey?.trim() || null,
    desktopSetup: DESKTOP_SETUP.has(raw.apiType),
    local: LOCAL.has(raw.id),
  };
}

/** Enabled providers first, then by name. ACP agents have their own screen. */
export function sortProviders(providers: Array<Provider>): Array<Provider> {
  return providers
    .filter((provider) => provider.id !== "acp")
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
}

/** Switched on, but it can't answer: it needs a key and has none. */
export function missesKey(provider: Provider): boolean {
  return provider.enabled && !provider.hasKey && !provider.desktopSetup && !provider.custom && !provider.local;
}

export type ProviderGroup = { title: string; providers: Array<Provider> };

/** What's in use, what only needs switching on, then the rest. Empty groups are left out. */
export function groupProviders(providers: Array<Provider>): Array<ProviderGroup> {
  const ready = (provider: Provider) => (provider.hasKey && !provider.local) || provider.custom;
  return [
    { title: "On", providers: providers.filter((provider) => provider.enabled) },
    { title: "Ready to switch on", providers: providers.filter((provider) => !provider.enabled && ready(provider)) },
    { title: "Not set up", providers: providers.filter((provider) => !provider.enabled && !ready(provider)) },
  ].filter((group) => group.providers.length > 0);
}

export function describeProvider(provider: Provider): string {
  if (missesKey(provider)) {
    return "Needs an API key to work";
  }
  if (provider.local) {
    return "Runs on your own machine";
  }
  if (provider.desktopSetup) {
    return "Set up in Argos on your computer";
  }
  return provider.hasKey ? "API key saved" : "No API key";
}

export async function listProviders(client: RouteClient): Promise<Array<Provider>> {
  const { providers } = await client.route<{ providers: Array<RawProvider> }>("providers.listSummaries", {});
  return sortProviders(providers.map(toProvider));
}

/** Changes only the given fields. */
export async function updateProvider(client: RouteClient, providerId: string, updates: ProviderPatch): Promise<void> {
  await client.route("providers.update", { providerId, updates });
}

export async function addProvider(
  client: RouteClient,
  input: { name: string; apiType: string; baseUrl: string; apiKey: string },
): Promise<string> {
  const id = `custom-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  await client.route("providers.add", { provider: { ...input, id, enable: true, custom: true } });
  return id;
}

export async function removeProvider(client: RouteClient, providerId: string): Promise<void> {
  await client.route("providers.remove", { providerId });
}

/** Resolves when the provider answers; throws what went wrong otherwise. */
export async function testProvider(client: RouteClient, providerId: string, modelId?: string): Promise<void> {
  const { isOk, errorMsg } = await client.route<{ isOk: boolean; errorMsg: string | null }>(
    "providers.testConnection",
    { providerId, ...(modelId && { modelId }) },
    SLOW_MS,
  );
  if (!isOk) {
    throw new Error(errorMsg || "The provider didn't accept the connection.");
  }
}

export async function refreshModels(client: RouteClient, providerId: string): Promise<void> {
  await client.route("providers.refreshModels", { providerId }, SLOW_MS);
}

type RawModel = { id: string; name?: string };

/** A stored model is off until switched on; one added by hand is on until switched off. */
export function toModels(
  lists: { providerModels: Array<RawModel>; customModels: Array<RawModel> },
  statuses: Map<string, boolean>,
): Array<ProviderModel> {
  const models = new Map<string, ProviderModel>();
  const add = (model: RawModel, custom: boolean) => {
    if (!models.has(model.id)) {
      const name = model.name?.trim() || model.id;
      models.set(model.id, { id: model.id, name, custom, enabled: statuses.get(model.id) ?? custom });
    }
  };
  lists.providerModels.forEach((model) => add(model, false));
  lists.customModels.forEach((model) => add(model, true));
  return [...models.values()];
}

export async function listModels(client: RouteClient, providerId: string): Promise<Array<ProviderModel>> {
  const [lists, { entries }] = await Promise.all([
    client.route<{ providerModels: Array<RawModel>; customModels: Array<RawModel> }>("providers.listModels", {
      providerId,
    }),
    client.route<{ entries: Array<{ providerId: string; modelId: string; enabled: boolean }> }>(
      "models.statusSnapshot",
      {},
    ),
  ]);
  const own = entries.filter((entry) => entry.providerId === providerId);
  return toModels(lists, new Map(own.map((entry) => [entry.modelId, entry.enabled])));
}

export async function setModelEnabled(
  client: RouteClient,
  providerId: string,
  modelId: string,
  enabled: boolean,
): Promise<void> {
  await client.route("models.setStatus", { providerId, modelId, enabled });
}
