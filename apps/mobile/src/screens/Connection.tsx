import { useCallback, useEffect, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ArgosClient, ServerHealth } from "../lib/argos";
import { ago, describeConnection, duration } from "../lib/connection";
import { useServer } from "../lib/server";
import { useConnection, useNow } from "../lib/useConnection";
import { TONE_COLOR } from "../ui/ConnectionBanner";
import { Button } from "../ui/Pressable";
import { ScreenHeader } from "../ui/ScreenHeader";
import { colors, radius, size, space, typography } from "../ui/theme";
import type { ScreenNavigation } from "./routes";

type HealthCheck =
  | { state: "checking" }
  | { state: "ok"; health: ServerHealth; at: number }
  | { state: "failed"; message: string; at: number };

/** Health check as a settled result; never rejects. */
async function checkServer(client: ArgosClient): Promise<HealthCheck> {
  try {
    return { state: "ok", health: await client.health(), at: Date.now() };
  } catch (error) {
    return { state: "failed", message: error instanceof Error ? error.message : String(error), at: Date.now() };
  }
}

/** Everything about the link to the paired server: status, server details, retry and sign-out. */
export function ConnectionScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<ScreenNavigation<"Connection">>();
  const { client, connection, onDisconnect } = useServer();
  const info = useConnection(client);
  const now = useNow(true);
  const [check, setCheck] = useState<HealthCheck>({ state: "checking" });

  const probe = useCallback(() => {
    checkServer(client)
      .then(setCheck)
      .catch((error: unknown) => console.error("[connection] check failed", error));
  }, [client]);

  useEffect(probe, [probe]);

  const runCheck = () => {
    setCheck({ state: "checking" });
    probe();
  };

  const summary = describeConnection(info, now);
  const version = check.state === "ok" ? check.health.version : info.serverVersion;

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader title="Connection" onBack={() => navigation.goBack()} />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{ paddingHorizontal: space.lg, paddingBottom: insets.bottom + space.xl, gap: space.xl }}
        >
          <View
            layout={{ padding: space.lg, gap: space.sm, borderWidth: 1 }}
            style={{ cornerRadius: radius.lg, background: colors.surface, borderColor: colors.border }}
          >
            <View layout={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
              <View
                layout={{ width: size.statusDot + 3, height: size.statusDot + 3 }}
                style={{ cornerRadius: radius.pill, background: TONE_COLOR[summary.tone] }}
              />
              <Text {...typography.headline} color={colors.text}>
                {summary.label}
              </Text>
            </View>
            <Text {...typography.callout} color={colors.textMuted}>
              {summary.detail}
            </Text>
            <View layout={{ flexDirection: "row", gap: space.sm, marginTop: space.sm }}>
              {info.status === "offline" ? (
                <View layout={{ flex: 1 }}>
                  <Button label="Reconnect now" onPress={() => client.reconnectNow()} />
                </View>
              ) : null}
              <View layout={{ flex: 1 }}>
                <Button
                  label={check.state === "checking" ? "Checking…" : "Check server"}
                  variant={info.status === "offline" ? "quiet" : "primary"}
                  disabled={check.state === "checking"}
                  onPress={runCheck}
                />
              </View>
            </View>
          </View>

          <Section title="Server">
            <Row label="Name" value={connection.serverName} />
            <Row label="Address" value={connection.origin} />
            <Row label="Version" value={version ? `v${version.replace(/^v/, "")}` : "—"} />
            {check.state === "ok" ? (
              <>
                <Row label="Response time" value={`${check.health.latencyMs} ms`} />
                <Row label="Server uptime" value={duration(check.health.uptimeMs)} />
                <Row label="Checked" value={ago(check.at, now)} />
              </>
            ) : check.state === "failed" ? (
              <Row label="Check" value={check.message} tone="danger" />
            ) : (
              <Row label="Check" value="Checking…" />
            )}
          </Section>

          <Section title="Live updates">
            <Row
              label="State"
              value={
                info.status === "online" && info.connectedAt !== null
                  ? `Connected for ${duration(now - info.connectedAt)}`
                  : info.status === "connecting"
                    ? "Connecting…"
                    : info.status === "revoked"
                      ? "Signed out"
                      : "Down"
              }
            />
            {info.status !== "online" ? (
              <Row
                label="Last connected"
                value={info.lastOnlineAt !== null ? ago(info.lastOnlineAt, now) : "Not yet"}
              />
            ) : null}
            {info.status === "offline" && info.nextRetryAt !== null ? (
              <Row
                label="Next retry"
                value={`in ${Math.max(0, Math.ceil((info.nextRetryAt - now) / 1000))}s (attempt ${info.attempt})`}
              />
            ) : null}
            {info.lastError ? <Row label="Last problem" value={info.lastError} tone="muted" /> : null}
          </Section>

          <Section title="Requests">
            <Row
              label="Last success"
              value={info.lastRequestOkAt !== null ? ago(info.lastRequestOkAt, now) : "None yet"}
            />
            {info.lastRequestFailedAt !== null ? (
              <Row
                label="Last failure"
                value={`${ago(info.lastRequestFailedAt, now)}: ${info.lastRequestError ?? "unknown error"}`}
                tone="muted"
              />
            ) : null}
          </Section>

          <Section title="Notifications">
            <Text {...typography.callout} color={colors.textMuted}>
              Get an alert when a chat needs you or finishes, even with Argos closed.
            </Text>
            <Button label="Set up notifications" variant="quiet" onPress={() => navigation.push("Notifications")} />
          </Section>

          <Section title="This phone">
            <Row label="Paired" value={new Date(connection.pairedAt).toLocaleDateString()} />
            <Text {...typography.footnote} color={colors.textFaint}>
              Disconnecting signs this phone out. You'll need a new pairing code from the server to connect again.
            </Text>
            <Button label="Disconnect this phone" variant="quiet" onPress={onDisconnect} />
          </Section>
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View layout={{ gap: space.sm }}>
      <Text {...typography.caption} fontWeight="semibold" color={colors.textFaint}>
        {title.toUpperCase()}
      </Text>
      <View
        layout={{ paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.md, borderWidth: 1 }}
        style={{ cornerRadius: radius.lg, background: colors.surface, borderColor: colors.border }}
      >
        {children}
      </View>
    </View>
  );
}

function Row({ label, value, tone }: { label: string; value: string; tone?: "danger" | "muted" }) {
  return (
    <View layout={{ flexDirection: "row", gap: space.md, alignItems: "flex-start" }}>
      <Text {...typography.callout} color={colors.textMuted} layout={{ width: 120, flexShrink: 0 }}>
        {label}
      </Text>
      <Text
        {...typography.callout}
        color={tone === "danger" ? colors.danger : tone === "muted" ? colors.textMuted : colors.text}
        layout={{ flex: 1 }}
        textAlign="end"
      >
        {value}
      </Text>
    </View>
  );
}
