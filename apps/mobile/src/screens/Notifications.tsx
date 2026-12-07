import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import { copyText, openUrl } from "../lib/device";
import {
  NTFY_PLAY_STORE,
  PUSH_EVENTS,
  fetchPushSettings,
  ntfySubscribeUrl,
  sendTestPush,
  updatePushSettings,
} from "../lib/push";
import type { PushPatch, PushSettings } from "../lib/push";
import { useServer } from "../lib/server";
import { Field } from "../ui/Field";
import { Button } from "../ui/Pressable";
import { ScreenHeader } from "../ui/ScreenHeader";
import { Toggle } from "../ui/Toggle";
import { colors, radius, space, typography } from "../ui/theme";
import type { ScreenNavigation } from "./routes";

type Status = { tone: "ok" | "danger" | "muted"; text: string } | null;

/**
 * Push notifications through ntfy: the server posts to a private topic and the ntfy app on
 * this phone shows the alerts, also when Argos is closed. Tapping one opens the chat.
 */
export function NotificationsScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<ScreenNavigation<"Notifications">>();
  const { client } = useServer();
  const [settings, setSettings] = useState<PushSettings | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [saving, setSaving] = useState(false);
  const [server, setServer] = useState("");
  const [token, setToken] = useState("");

  useEffect(() => {
    fetchPushSettings(client)
      .then((loaded) => {
        setSettings(loaded);
        setServer(loaded.server);
      })
      .catch((error: unknown) =>
        setStatus({
          tone: "danger",
          text:
            error instanceof Error && /unknown route|not found/i.test(error.message)
              ? "This server's Argos is too old for notifications. Update it, then try again."
              : error instanceof Error
                ? error.message
                : "Couldn't load the settings.",
        }),
      );
  }, [client]);

  const save = useCallback(
    (patch: PushPatch, done?: string) => {
      setSaving(true);
      updatePushSettings(client, patch)
        .then((next) => {
          setSettings(next);
          setServer(next.server);
          setStatus(done ? { tone: "ok", text: done } : null);
          setSaving(false);
        })
        .catch((error: unknown) => {
          setStatus({ tone: "danger", text: error instanceof Error ? error.message : "Couldn't save that." });
          setSaving(false);
        });
    },
    [client],
  );

  function sendTest() {
    setStatus({ tone: "muted", text: "Sending…" });
    sendTestPush(client)
      .then((result) =>
        setStatus(
          result.sent
            ? { tone: "ok", text: "Sent. It should show up on every phone subscribed to the topic." }
            : { tone: "danger", text: result.error ?? "ntfy didn't accept it." },
        ),
      )
      .catch((error: unknown) =>
        setStatus({ tone: "danger", text: error instanceof Error ? error.message : "Couldn't send it." }),
      );
  }

  function subscribe(current: PushSettings) {
    if (!openUrl(ntfySubscribeUrl(current.server, current.topic))) {
      setStatus({ tone: "danger", text: "Install the ntfy app first, then tap Subscribe again." });
    }
  }

  function copyTopic(current: PushSettings) {
    setStatus(
      copyText(current.topic)
        ? { tone: "ok", text: "Topic copied." }
        : { tone: "danger", text: "Copying isn't available on this phone." },
    );
  }

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader title="Notifications" subtitle="Through the ntfy app" onBack={() => navigation.goBack()} />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{ paddingHorizontal: space.lg, paddingBottom: insets.bottom + space.xl, gap: space.xl }}
        >
          {status ? (
            <Text
              {...typography.callout}
              color={status.tone === "danger" ? colors.danger : status.tone === "ok" ? colors.text : colors.textMuted}
            >
              {status.text}
            </Text>
          ) : null}

          {settings ? (
            <>
              <Card>
                <SwitchRow
                  title="Send notifications"
                  detail="When chats need you or finish, even with Argos closed."
                  on={settings.enabled}
                  disabled={saving}
                  onToggle={() => save({ enabled: !settings.enabled })}
                />
              </Card>

              <Section title="Set up this phone">
                <Step number={1} text="Install ntfy, a free notifications app.">
                  <Button label="Get ntfy" variant="quiet" onPress={() => void openUrl(NTFY_PLAY_STORE)} />
                </Step>
                <Step number={2} text="Subscribe it to this server's private topic.">
                  <Button label="Subscribe in ntfy" onPress={() => subscribe(settings)} />
                </Step>
                <Step number={3} text="Check that alerts arrive.">
                  <Button label="Send a test" variant="quiet" onPress={sendTest} />
                </Step>
                <Text {...typography.footnote} color={colors.textFaint}>
                  {`Topic ${settings.topic}. Anyone who knows it can read the alerts, so keep it private.`}
                </Text>
                <Button label="Copy topic" variant="quiet" onPress={() => copyTopic(settings)} />
              </Section>

              <Section title="Notify me when">
                {PUSH_EVENTS.map((event) => (
                  <SwitchRow
                    key={event.key}
                    title={event.label}
                    detail={event.detail}
                    on={settings.events[event.key]}
                    disabled={saving}
                    onToggle={() => save({ events: { [event.key]: !settings.events[event.key] } })}
                  />
                ))}
              </Section>

              <Section title="Server">
                <Field
                  label="ntfy server"
                  defaultValue={settings.server}
                  placeholder="https://ntfy.sh"
                  onChange={setServer}
                />
                <Field
                  label="Access token"
                  placeholder={settings.hasToken ? "Saved. Type a new one to replace it" : "Only for protected servers"}
                  onChange={setToken}
                />
                <Button
                  label={saving ? "Saving…" : "Save server"}
                  disabled={saving || !server.trim()}
                  onPress={() =>
                    save({ server: server.trim(), ...(token.trim() && { token: token.trim() }) }, "Server saved.")
                  }
                />
                {settings.hasToken ? (
                  <Button
                    label="Remove access token"
                    variant="quiet"
                    disabled={saving}
                    onPress={() => save({ token: null }, "Token removed.")}
                  />
                ) : null}
              </Section>
            </>
          ) : status ? null : (
            <Text {...typography.callout} color={colors.textMuted}>
              Loading…
            </Text>
          )}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}

function Card({ children }: { children: ReactNode }) {
  return (
    <View
      layout={{ padding: space.lg, gap: space.md, borderWidth: 1 }}
      style={{ cornerRadius: radius.lg, background: colors.surface, borderColor: colors.border }}
    >
      {children}
    </View>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View layout={{ gap: space.sm }}>
      <Text {...typography.caption} fontWeight="semibold" color={colors.textFaint}>
        {title.toUpperCase()}
      </Text>
      <Card>{children}</Card>
    </View>
  );
}

function SwitchRow({
  title,
  detail,
  on,
  disabled,
  onToggle,
}: {
  title: string;
  detail: string;
  on: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
      <View layout={{ flex: 1, gap: space.xs }}>
        <Text {...typography.body} fontWeight="medium" color={colors.text}>
          {title}
        </Text>
        <Text {...typography.footnote} color={colors.textMuted}>
          {detail}
        </Text>
      </View>
      <Toggle on={on} disabled={disabled} onToggle={onToggle} />
    </View>
  );
}

function Step({ number, text, children }: { number: number; text: string; children: ReactNode }) {
  return (
    <View layout={{ gap: space.sm }}>
      <Text {...typography.callout} color={colors.text}>
        {`${number}. ${text}`}
      </Text>
      {children}
    </View>
  );
}
