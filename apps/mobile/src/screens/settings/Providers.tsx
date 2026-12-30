import { useCallback, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";
import { openUrl } from "../../lib/device";
import { useServer } from "../../lib/server";
import {
  API_TYPES,
  addProvider,
  describeProvider,
  groupProviders,
  listModels,
  listProviders,
  missesKey,
  refreshModels,
  removeProvider,
  setModelEnabled,
  testProvider,
  updateProvider,
} from "../../lib/settings/providers";
import type { ProviderModel } from "../../lib/settings/providers";
import { count } from "../../lib/settings/shared";
import { useSettings } from "../../lib/settings/useSettings";
import { ActionSheet } from "../../ui/ActionSheet";
import { Field } from "../../ui/Field";
import { Button } from "../../ui/Pressable";
import { ProviderTile } from "../../ui/ProviderTile";
import { HeaderActions, IconButton, Pill } from "../../ui/ScreenHeader";
import {
  SettingsForm,
  SettingsNote,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsStatus,
} from "../../ui/SettingsPage";
import { space } from "../../ui/theme";
import type { Routes, ScreenNavigation } from "../routes";

/** Rows of one list drawn at once; a search narrows the rest. */
const MAX_ROWS = 60;

const matches = (query: string, ...texts: Array<string>): boolean => {
  const needle = query.trim().toLowerCase();
  return texts.some((text) => text.toLowerCase().includes(needle));
};

export function ProvidersScreen() {
  const navigation = useNavigation<ScreenNavigation<"Providers">>();
  const { client } = useServer();
  const { params } = useRoute<{ key: string; name: "Providers"; params: Routes["Providers"] }>();
  const { data, failure, notice } = useSettings(
    useCallback(() => listProviders(client), [client]),
    params?.notice,
  );
  const [query, setQuery] = useState("");

  const found = (data ?? []).filter((provider) => matches(query, provider.name));
  return (
    <SettingsPage
      title="Providers"
      onBack={() => navigation.goBack()}
      notice={notice}
      trailing={
        <HeaderActions>
          <IconButton icon="plus" onPress={() => navigation.push("AddProvider")} />
        </HeaderActions>
      }
    >
      <Field label="Search" placeholder="OpenAI, Anthropic…" onChange={setQuery} />
      {data ? null : <SettingsStatus failure={failure} />}
      {groupProviders(found).map((group) => (
        <SettingsSection key={group.title} title={group.title}>
          {group.providers.map((provider) => (
            <SettingsRow
              key={provider.id}
              tile={<ProviderTile id={provider.id} name={provider.name} />}
              title={provider.name}
              // A title already says "Not set up"; only what isn't obvious gets a line of its own.
              detail={
                group.title === "Not set up" && !provider.desktopSetup && !provider.local
                  ? null
                  : describeProvider(provider)
              }
              detailTone={missesKey(provider) ? "attention" : "muted"}
              onPress={() => navigation.push("Provider", { providerId: provider.id, name: provider.name })}
            />
          ))}
        </SettingsSection>
      ))}
      {data && found.length === 0 ? <SettingsNote text="No providers match." /> : null}
    </SettingsPage>
  );
}

export function ProviderScreen() {
  const navigation = useNavigation<ScreenNavigation<"Provider">>();
  const { providerId, name } = useRoute<{ key: string; name: "Provider"; params: Routes["Provider"] }>().params;
  const { client } = useServer();
  const { data, failure, busy, notice, act } = useSettings(
    useCallback(async () => {
      const [providers, models] = await Promise.all([listProviders(client), listModels(client, providerId)]);
      return { provider: providers.find((provider) => provider.id === providerId) ?? null, models };
    }, [client, providerId]),
  );
  const [key, setKey] = useState("");
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  /** Remounts the key field empty once a key is saved. */
  const [keySaves, setKeySaves] = useState(0);
  const [confirm, setConfirm] = useState<"key" | "provider" | null>(null);

  const provider = data?.provider;
  if (!provider) {
    return (
      <SettingsPage title={name} onBack={() => navigation.goBack()}>
        <SettingsStatus failure={data ? "This provider no longer exists." : failure} />
      </SettingsPage>
    );
  }

  const typedKey = key.trim();
  const typedUrl = baseUrl?.trim() ?? provider.baseUrl;
  const dirty = typedKey !== "" || typedUrl !== provider.baseUrl;

  const save = () =>
    act("save", async () => {
      // Only what changed: the key field is empty because the saved key is never shown.
      await updateProvider(client, providerId, {
        ...(typedKey && { apiKey: typedKey }),
        ...(typedUrl !== provider.baseUrl && { baseUrl: typedUrl }),
      });
      setKey("");
      setKeySaves((saves) => saves + 1);
      return { tone: "ok", text: "Saved." };
    });
  // A test needs a model; one that is switched on is the best guess at one that works.
  const testModel = (data.models.find((model) => model.enabled) ?? data.models[0])?.id;

  return (
    <SettingsPage
      title={provider.name}
      subtitle={provider.custom ? "Added by you" : null}
      onBack={() => navigation.goBack()}
      notice={notice}
      sheet={
        confirm === "key" ? (
          <ActionSheet
            title="Remove the API key?"
            message="Chats can't use this provider until you add another one."
            actions={[
              {
                label: "Remove key",
                destructive: true,
                onPress: () => {
                  setConfirm(null);
                  void act("save", async () => {
                    await updateProvider(client, providerId, { apiKey: "" });
                    return { tone: "ok", text: "Key removed." };
                  });
                },
              },
            ]}
            onClose={() => setConfirm(null)}
          />
        ) : confirm === "provider" ? (
          <ActionSheet
            title={`Remove ${provider.name}?`}
            message="Its key and models go with it. Chats that use it need another model."
            actions={[
              {
                label: "Remove provider",
                destructive: true,
                onPress: () => {
                  setConfirm(null);
                  void act("remove", () => removeProvider(client, providerId)).then((worked) => {
                    if (worked) {
                      navigation.goBack();
                    }
                  });
                },
              },
            ]}
            onClose={() => setConfirm(null)}
          />
        ) : null
      }
    >
      <SettingsSection>
        <SettingsRow
          title="Use this provider"
          detail="Its models show up in the model picker."
          toggle={{
            on: provider.enabled,
            disabled: busy !== null,
            onToggle: () => void act("enable", () => updateProvider(client, providerId, { enable: !provider.enabled })),
          }}
        />
      </SettingsSection>

      {provider.desktopSetup ? (
        <SettingsNote text="This provider signs in with an account or several credentials. Set those up in Argos on your computer." />
      ) : (
        <SettingsSection title="Access">
          <SettingsForm>
            <Field
              key={`key-${keySaves}`}
              label="API key"
              placeholder={provider.hasKey ? "Saved. Type a new one to replace it." : "Paste your key"}
              hint="It's saved on the server, not on this phone."
              onChange={setKey}
            />
            <Field label="Base URL" placeholder="https://" defaultValue={provider.baseUrl} onChange={setBaseUrl} />
            <Button
              label={busy === "save" ? "Saving…" : "Save"}
              disabled={!dirty || busy !== null}
              onPress={() => void save()}
            />
          </SettingsForm>
          {provider.keyUrl && !provider.hasKey ? (
            <SettingsRow title="Get an API key" tone="action" onPress={() => void openUrl(provider.keyUrl ?? "")} />
          ) : null}
          {provider.hasKey ? (
            <SettingsRow title="Remove the key" tone="danger" onPress={() => setConfirm("key")} />
          ) : null}
        </SettingsSection>
      )}

      <SettingsSection footer={dirty ? "Save your changes before testing." : null}>
        <SettingsRow
          title={busy === "test" ? "Testing…" : "Test the connection"}
          tone="action"
          onPress={() =>
            void act(
              "test",
              async () => {
                await testProvider(client, providerId, testModel);
                return { tone: "ok", text: "It works." };
              },
              "Testing…",
            )
          }
        />
        <SettingsRow
          title={busy === "models" ? "Refreshing…" : "Refresh the model list"}
          tone="action"
          onPress={() =>
            void act(
              "models",
              async () => {
                await refreshModels(client, providerId);
                return { tone: "ok", text: "The model list is up to date." };
              },
              "Asking the provider for its models…",
            )
          }
        />
      </SettingsSection>

      <Models
        models={data.models}
        disabled={busy !== null}
        onToggle={(model) =>
          void act(`model-${model.id}`, () => setModelEnabled(client, providerId, model.id, !model.enabled))
        }
      />

      {provider.custom ? (
        <SettingsSection>
          <SettingsRow title="Remove this provider" tone="danger" onPress={() => setConfirm("provider")} />
        </SettingsSection>
      ) : null}
    </SettingsPage>
  );
}

function Models({
  models,
  disabled,
  onToggle,
}: {
  models: Array<ProviderModel>;
  disabled: boolean;
  onToggle: (model: ProviderModel) => void;
}) {
  const [query, setQuery] = useState("");
  const [onlyOn, setOnlyOn] = useState(false);
  if (models.length === 0) {
    return <SettingsNote text="No models yet. Refresh the model list to load them." />;
  }
  const on = models.filter((model) => model.enabled);
  const found = (onlyOn ? on : models).filter((model) => matches(query, model.name, model.id));
  const hidden = found.length - MAX_ROWS;
  return (
    <View layout={{ gap: space.md }}>
      <Field label="Find a model" placeholder="Name" onChange={setQuery} />
      <View layout={{ flexDirection: "row", gap: space.sm }}>
        <Pill label={`All (${models.length})`} active={!onlyOn} onPress={() => setOnlyOn(false)} />
        <Pill label={`On (${on.length})`} active={onlyOn} onPress={() => setOnlyOn(true)} />
      </View>
      {found.length > 0 ? (
        <SettingsSection
          title="Models"
          footer={hidden > 0 ? `${count(hidden, "more model")}. Search to find them.` : null}
        >
          {found.slice(0, MAX_ROWS).map((model) => (
            <SettingsRow
              key={model.id}
              title={model.name}
              detail={model.name === model.id ? null : model.id}
              toggle={{ on: model.enabled, disabled, onToggle: () => onToggle(model) }}
            />
          ))}
        </SettingsSection>
      ) : (
        <SettingsNote text={onlyOn && on.length === 0 ? "No models are on." : "No models match."} />
      )}
    </View>
  );
}

export function AddProviderScreen() {
  const navigation = useNavigation<ScreenNavigation<"AddProvider">>();
  const { client } = useServer();
  const [apiType, setApiType] = useState<string>(API_TYPES[0].value);
  const [picking, setPicking] = useState(false);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ready = name.trim() !== "" && /^https?:\/\/\S+$/i.test(baseUrl.trim());

  async function add() {
    setSaving(true);
    setError(null);
    try {
      const input = { name: name.trim(), apiType, baseUrl: baseUrl.trim(), apiKey: apiKey.trim() };
      await addProvider(client, input);
      // Not `replace`: NitroUI's stack goes blank on the way back from a replaced screen.
      navigation.popTo("Providers", {
        notice: { tone: "ok", text: `${input.name} is added. Open it to switch on its models.` },
      });
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Couldn't add it.");
      setSaving(false);
    }
  }

  return (
    <SettingsPage
      title="Add a provider"
      onBack={() => navigation.goBack()}
      notice={error ? { tone: "danger", text: error } : null}
      sheet={
        picking ? (
          <ActionSheet
            title="API format"
            actions={API_TYPES.map((type) => ({
              label: type.label,
              selected: type.value === apiType,
              onPress: () => {
                setApiType(type.value);
                setPicking(false);
              },
            }))}
            onClose={() => setPicking(false)}
          />
        ) : null
      }
    >
      <Field label="Name" placeholder="My provider" onChange={setName} />
      <Field
        label="Base URL"
        placeholder={apiType === "ollama" ? "http://localhost:11434" : "https://api.example.com/v1"}
        hint="As the server reaches it: localhost means the server, not this phone."
        onChange={setBaseUrl}
      />
      <Field label="API key" placeholder="Optional" onChange={setApiKey} />
      <SettingsSection footer="Most services and local servers use OpenAI Completions.">
        <SettingsRow
          title="API format"
          detail={API_TYPES.find((type) => type.value === apiType)?.label}
          onPress={() => setPicking(true)}
        />
      </SettingsSection>
      <Button label={saving ? "Adding…" : "Add provider"} disabled={!ready || saving} onPress={() => void add()} />
    </SettingsPage>
  );
}
