import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { ListDataSource, List, ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import {
  fetchAcpOptions,
  fetchModelGroups,
  filterModelGroups,
  findAcpModelOption,
  setAcpOption,
  setSessionModel,
} from "../lib/models";
import type { AcpOption, ModelChoice, ModelGroup } from "../lib/models";
import { updateArgosAgent } from "../lib/settings/agents";
import { useServer } from "../lib/server";
import { Field } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { Pressable } from "../ui/Pressable";
import { Pill, ScreenHeader } from "../ui/ScreenHeader";
import { colors, radius, size, space, typography } from "../ui/theme";
import type { Routes, ScreenNavigation } from "./routes";

type Rows = {
  provider: { name: string };
  model: { choice: ModelChoice; detail: string | null; selected: boolean };
};

type Loaded =
  | { state: "loading" }
  | { state: "failed"; message: string }
  | { state: "argos"; groups: Array<ModelGroup> }
  | { state: "acp"; option: AcpOption | null };

/**
 * Picks the model of a chat. Argos agents: the server's enabled models; an open chat switches
 * right away, a new chat starts with the pick. ACP agents: the running agent's model option.
 */
export function ModelScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<ScreenNavigation<"Model">>();
  const route = useRoute<{ key: string; name: "Model"; params: Routes["Model"] }>();
  const { sessionId, draft, agentType, current, agentId } = route.params;
  const { client } = useServer();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [query, setQuery] = useState("");
  /** Shows one provider's models; null for all. A search always covers every provider. */
  const [providerId, setProviderId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load =
      agentType === "acp" && sessionId
        ? fetchAcpOptions(client, sessionId).then((options): Loaded => ({
            state: "acp",
            option: findAcpModelOption(options),
          }))
        : fetchModelGroups(client).then((groups): Loaded => ({ state: "argos", groups }));
    load
      .then(setLoaded)
      .catch((error_: unknown) =>
        setLoaded({ state: "failed", message: error_ instanceof Error ? error_.message : "Couldn't load models." }),
      );
  }, [client, agentType, sessionId]);

  // ACP choices share the Argos row shape; providerId "acp" marks them.
  const groups = useMemo((): Array<ModelGroup> => {
    if (loaded.state === "argos") {
      const shown =
        providerId && !query.trim() ? loaded.groups.filter((group) => group.providerId === providerId) : loaded.groups;
      return filterModelGroups(shown, query);
    }
    if (loaded.state === "acp" && loaded.option) {
      const models = (loaded.option.options ?? []).map((choice) => ({
        providerId: "acp",
        modelId: choice.value,
        name: choice.label || choice.value,
      }));
      return filterModelGroups([{ providerId: "acp", providerName: "", models }], query);
    }
    return [];
  }, [loaded, query, providerId]);

  const choose = useCallback(
    async (choice: ModelChoice) => {
      setSaving(true);
      setError(null);
      try {
        if (agentId) {
          await updateArgosAgent(client, agentId, {
            config: { defaultModelPreset: { providerId: choice.providerId, modelId: choice.modelId } },
          });
          navigation.goBack();
          return;
        }
        if (sessionId && loaded.state === "acp" && loaded.option) {
          await setAcpOption(client, sessionId, loaded.option.id, choice.modelId);
        } else if (sessionId) {
          await setSessionModel(client, sessionId, choice);
        }
        // A new chat's ACP session is only its draft: the chat stays new until the first message.
        navigation.popTo("Chat", { sessionId: draft ? null : sessionId, model: choice }, { merge: true });
      } catch (error_) {
        setError(error_ instanceof Error ? error_.message : "Couldn't change the model.");
        setSaving(false);
      }
    },
    [client, agentId, draft, sessionId, loaded, navigation],
  );

  const dataSource = useMemo(
    () =>
      new ListDataSource<Rows>({
        isContentEqualByType: {
          provider: (a, b) => a.data.name === b.data.name,
          model: (a, b) => a.data.choice === b.data.choice && a.data.selected === b.data.selected,
        },
      }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    const descriptions =
      loaded.state === "acp" && loaded.option
        ? new Map((loaded.option.options ?? []).map((choice) => [choice.value, choice.description?.trim() || null]))
        : null;
    dataSource.replaceData(
      groups.flatMap((group) => [
        ...(group.providerName
          ? [{ key: `provider:${group.providerId}`, type: "provider" as const, data: { name: group.providerName } }]
          : []),
        ...group.models.map((choice) => ({
          key: `${choice.providerId}:${choice.modelId}`,
          type: "model" as const,
          data: {
            choice,
            detail: descriptions?.get(choice.modelId) ?? (choice.name === choice.modelId ? null : choice.modelId),
            selected: current?.providerId === choice.providerId && current.modelId === choice.modelId,
          },
        })),
      ]),
    );
  }, [dataSource, groups, loaded, current]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      provider: ({ item }) => (
        <Text
          {...typography.caption}
          fontWeight="semibold"
          color={colors.textFaint}
          layout={{ paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.xs }}
        >
          {item.data.name.toUpperCase()}
        </Text>
      ),
      model: ({ item }) => (
        <Pressable
          onPress={() => void choose(item.data.choice)}
          disabled={saving}
          layout={{
            paddingHorizontal: space.lg,
            paddingVertical: space.md,
            flexDirection: "row",
            alignItems: "center",
            gap: space.md,
          }}
        >
          <View layout={{ flex: 1, gap: 2 }}>
            <Text
              {...typography.body}
              fontWeight={item.data.selected ? "semibold" : "regular"}
              color={colors.text}
              numberOfLines={1}
            >
              {item.data.choice.name}
            </Text>
            {item.data.detail ? (
              <Text {...typography.footnote} color={colors.textFaint} numberOfLines={2}>
                {item.data.detail}
              </Text>
            ) : null}
          </View>
          {item.data.selected ? (
            <View
              layout={{ width: size.statusDot + 3, height: size.statusDot + 3 }}
              style={{ cornerRadius: radius.pill, background: colors.accent }}
            />
          ) : null}
        </Pressable>
      ),
    }),
    [choose, saving],
  );

  const empty =
    loaded.state === "loading"
      ? "Loading models…"
      : loaded.state === "failed"
        ? loaded.message
        : loaded.state === "acp" && !loaded.option
          ? "This agent doesn't offer a model choice right now. It shows up once the agent is running."
          : groups.length === 0
            ? query
              ? "No models match."
              : "No models are on. Switch some on in Settings → Providers."
            : null;

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader
        title="Model"
        subtitle={
          agentId
            ? "For this agent's new chats"
            : draft || !sessionId
              ? "For this new chat"
              : "Applies from your next message"
        }
        onBack={() => navigation.goBack()}
      />
      <View layout={{ paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.sm }}>
        <Field label="Search" placeholder="Model or provider" onChange={setQuery} />
        {error ? (
          <Text {...typography.subhead} color={colors.danger}>
            {error}
          </Text>
        ) : null}
      </View>
      {loaded.state === "argos" && loaded.groups.length > 1 && !query.trim() ? (
        <ScrollView layout={{ flex: 0, flexDirection: "row" }} showsHorizontalScrollIndicator={false}>
          <ScrollViewContent
            layout={{ flexShrink: 0, flexDirection: "row", gap: space.sm, paddingHorizontal: space.lg }}
          >
            <Pill label="All" active={providerId === null} onPress={() => setProviderId(null)} />
            {loaded.groups.map((group) => (
              <Pill
                key={group.providerId}
                label={group.providerName}
                active={providerId === group.providerId}
                onPress={() => setProviderId(group.providerId)}
              />
            ))}
          </ScrollViewContent>
        </ScrollView>
      ) : null}
      {empty ? (
        <View layout={{ flex: 1, alignItems: "center", padding: space.xl, gap: space.md }}>
          <Icon name="search" size={size.icon.lg} color={colors.textFaint} />
          <Text
            {...typography.callout}
            color={loaded.state === "failed" ? colors.danger : colors.textMuted}
            textAlign="center"
          >
            {empty}
          </Text>
        </View>
      ) : (
        <List
          dataSource={dataSource}
          renderers={renderers}
          contentPadding={{ bottom: insets.bottom + space.lg }}
          layout={{ flex: 1 }}
        />
      )}
    </View>
  );
}
