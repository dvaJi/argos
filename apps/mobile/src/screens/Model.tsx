import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { createListDataSource, List, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import { fetchAcpModelOption, fetchModelGroups, filterModelGroups, setAcpModel, setSessionModel } from "../lib/models";
import type { AcpModelOption, ModelChoice, ModelGroup } from "../lib/models";
import { useServer } from "../lib/server";
import { Field } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { Pressable } from "../ui/Pressable";
import { ScreenHeader } from "../ui/ScreenHeader";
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
  | { state: "acp"; option: AcpModelOption | null };

/**
 * Picks the model of a chat. Argos agents: the server's enabled models; an open chat switches
 * right away, a new chat starts with the pick. ACP agents: the running agent's model option.
 */
export function ModelScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<ScreenNavigation<"Model">>();
  const route = useRoute<{ key: string; name: "Model"; params: Routes["Model"] }>();
  const { sessionId, draft, agentType, current } = route.params;
  const { client } = useServer();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load =
      agentType === "acp" && sessionId
        ? fetchAcpModelOption(client, sessionId).then((option): Loaded => ({ state: "acp", option }))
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
      return filterModelGroups(loaded.groups, query);
    }
    if (loaded.state === "acp" && loaded.option) {
      const models = loaded.option.choices.map((choice) => ({
        providerId: "acp",
        modelId: choice.value,
        name: choice.label,
      }));
      return filterModelGroups([{ providerId: "acp", providerName: "", models }], query);
    }
    return [];
  }, [loaded, query]);

  const choose = useCallback(
    async (choice: ModelChoice) => {
      setSaving(true);
      setError(null);
      try {
        if (sessionId && loaded.state === "acp" && loaded.option) {
          await setAcpModel(client, sessionId, loaded.option, choice.modelId);
        } else if (sessionId) {
          await setSessionModel(client, sessionId, choice);
        }
        // A new chat's ACP session is only its draft: the chat stays new until the first message.
        navigation.popTo(
          "Chat",
          {
            sessionId: draft ? null : sessionId,
            model: choice,
            acpModelSessionId: agentType === "acp" ? sessionId : null,
          },
          { merge: true },
        );
      } catch (error_) {
        setError(error_ instanceof Error ? error_.message : "Couldn't change the model.");
        setSaving(false);
      }
    },
    [agentType, client, draft, sessionId, loaded, navigation],
  );

  const dataSource = useMemo(
    () =>
      createListDataSource<Rows>({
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
        ? new Map(loaded.option.choices.map((choice) => [choice.value, choice.description]))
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
              : "No models are enabled. Enable some in Settings → Providers in Argos on your computer."
            : null;

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader
        title="Model"
        subtitle={draft || !sessionId ? "For this new chat" : "Applies from your next message"}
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
