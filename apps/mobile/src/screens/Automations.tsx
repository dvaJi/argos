import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import {
  describeSchedule,
  describeTaskAction,
  describeTrigger,
  listAutomations,
  runTaskNow,
  setTaskEnabled,
  setTriggerEnabled,
} from "../lib/automations";
import type { ScheduledTask, Trigger } from "../lib/automations";
import { useServer } from "../lib/server";
import { relativeTime } from "../lib/time";
import { HeaderActions, IconButton, Pill, ScreenHeader } from "../ui/ScreenHeader";
import { Toggle } from "../ui/Toggle";
import { colors, radius, space, typography } from "../ui/theme";
import type { ScreenNavigation } from "./routes";

type Loaded =
  | { state: "loading" }
  | { state: "failed"; message: string }
  | { state: "ready"; tasks: Array<ScheduledTask>; triggers: Array<Trigger> };

/** Scheduled tasks and triggers from Argos on the computer: on/off switches and Run now. */
export function AutomationsScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<ScreenNavigation<"Automations">>();
  const { client } = useServer();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ranId, setRanId] = useState<string | null>(null);

  const load = useCallback(() => {
    listAutomations(client)
      .then(({ tasks, triggers }) => setLoaded({ state: "ready", tasks, triggers }))
      .catch((error_: unknown) =>
        setLoaded({
          state: "failed",
          message: error_ instanceof Error ? error_.message : "Couldn't load automations.",
        }),
      );
  }, [client]);
  useEffect(() => load(), [load]);

  async function act(id: string, task: () => Promise<void>, failure: string) {
    setBusyId(id);
    setError(null);
    try {
      await task();
      load();
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : failure);
    }
    setBusyId(null);
  }

  const ready = loaded.state === "ready" ? loaded : null;

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader
        title="Automations"
        subtitle="Set up in Argos on your computer"
        onBack={() => navigation.goBack()}
        trailing={
          <HeaderActions>
            <IconButton icon="refresh" onPress={load} />
          </HeaderActions>
        }
      />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{ paddingHorizontal: space.lg, paddingBottom: insets.bottom + space.xl, gap: space.md }}
        >
          {error ? (
            <Text {...typography.subhead} color={colors.danger}>
              {error}
            </Text>
          ) : null}
          {loaded.state === "loading" ? (
            <Text {...typography.callout} color={colors.textMuted}>
              Loading…
            </Text>
          ) : null}
          {loaded.state === "failed" ? (
            <Text {...typography.callout} color={colors.danger}>
              {loaded.message}
            </Text>
          ) : null}

          {ready ? (
            <>
              <SectionTitle title="Scheduled tasks" />
              {ready.tasks.length === 0 ? (
                <EmptyLine text="No scheduled tasks. Create them in Argos on your computer." />
              ) : null}
              {ready.tasks.map((task) => (
                <Card key={task.id}>
                  <TitleRow
                    title={task.name}
                    enabled={task.enabled}
                    disabled={busyId === task.id}
                    onToggle={() =>
                      void act(task.id, () => setTaskEnabled(client, task.id, !task.enabled), "Couldn't switch it.")
                    }
                  />
                  <Text {...typography.footnote} color={colors.textMuted}>
                    {describeSchedule(task.trigger)}
                  </Text>
                  <Text {...typography.footnote} color={colors.textFaint} numberOfLines={2}>
                    {describeTaskAction(task)}
                  </Text>
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
                    <Pill
                      label={busyId === task.id ? "Running…" : ranId === task.id ? "Started" : "Run now"}
                      disabled={busyId === task.id}
                      onPress={() =>
                        void act(
                          task.id,
                          async () => {
                            await runTaskNow(client, task.id);
                            setRanId(task.id);
                          },
                          "Couldn't run it.",
                        )
                      }
                    />
                    {task.lastFiredAt ? (
                      <Text {...typography.caption} color={colors.textFaint}>
                        {`Last ran ${relativeTime(task.lastFiredAt)} ago`}
                      </Text>
                    ) : null}
                  </View>
                </Card>
              ))}

              <SectionTitle title="Triggers" />
              {ready.triggers.length === 0 ? (
                <EmptyLine text="No triggers. Webhooks and folder watchers are set up on your computer." />
              ) : null}
              {ready.triggers.map((trigger) => (
                <Card key={trigger.id}>
                  <TitleRow
                    title={trigger.name}
                    enabled={trigger.enabled}
                    disabled={busyId === trigger.id}
                    onToggle={() =>
                      void act(
                        trigger.id,
                        () => setTriggerEnabled(client, trigger.id, !trigger.enabled),
                        "Couldn't switch it.",
                      )
                    }
                  />
                  <Text {...typography.footnote} color={colors.textMuted}>
                    {describeTrigger(trigger)}
                  </Text>
                  <Text {...typography.footnote} color={colors.textFaint} numberOfLines={2}>
                    {`Prompt: ${trigger.prompt}`}
                  </Text>
                  {trigger.lastError ? (
                    <Text {...typography.caption} color={colors.danger} numberOfLines={2}>
                      {`Last run failed: ${trigger.lastError}`}
                    </Text>
                  ) : trigger.lastRunAt ? (
                    <Text {...typography.caption} color={colors.textFaint}>
                      {`Last ran ${relativeTime(trigger.lastRunAt)} ago`}
                    </Text>
                  ) : null}
                </Card>
              ))}
            </>
          ) : null}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}

function SectionTitle({ title }: { title: string }) {
  return (
    <Text {...typography.caption} fontWeight="semibold" color={colors.textFaint} layout={{ paddingTop: space.md }}>
      {title.toUpperCase()}
    </Text>
  );
}

function EmptyLine({ text }: { text: string }) {
  return (
    <Text {...typography.callout} color={colors.textMuted}>
      {text}
    </Text>
  );
}

function Card({ children }: { children: ReactNode }) {
  return (
    <View layout={{ padding: space.lg, gap: space.sm }} style={{ cornerRadius: radius.md, background: colors.surface }}>
      {children}
    </View>
  );
}

function TitleRow({
  title,
  enabled,
  disabled,
  onToggle,
}: {
  title: string;
  enabled: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
      <Text {...typography.body} fontWeight="medium" color={colors.text} numberOfLines={2} layout={{ flex: 1 }}>
        {title}
      </Text>
      <Toggle on={enabled} disabled={disabled} onToggle={onToggle} />
    </View>
  );
}
