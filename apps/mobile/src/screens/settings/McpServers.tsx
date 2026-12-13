import { useCallback, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";
import { useServer } from "../../lib/server";
import {
  addServer,
  buildServer,
  describeServer,
  fetchMcp,
  removeServer,
  setMcpEnabled,
  setServerEnabled,
  startServer,
  stopServer,
} from "../../lib/settings/mcp";
import type { ServerKind } from "../../lib/settings/mcp";
import { errorText } from "../../lib/settings/shared";
import { useSettings } from "../../lib/settings/useSettings";
import type { Notice } from "../../lib/settings/useSettings";
import { ActionSheet } from "../../ui/ActionSheet";
import { Field } from "../../ui/Field";
import { Button } from "../../ui/Pressable";
import { HeaderActions, IconButton, Pill } from "../../ui/ScreenHeader";
import { SettingsNote, SettingsPage, SettingsRow, SettingsSection, SettingsStatus } from "../../ui/SettingsPage";
import { space } from "../../ui/theme";
import type { Routes, ScreenNavigation } from "../routes";

export function McpServersScreen() {
  const navigation = useNavigation<ScreenNavigation<"McpServers">>();
  const { client } = useServer();
  const { params } = useRoute<{ key: string; name: "McpServers"; params: Routes["McpServers"] }>();
  const { data, failure, busy, notice, act } = useSettings(
    useCallback(() => fetchMcp(client), [client]),
    params?.notice,
  );

  return (
    <SettingsPage
      title="MCP servers"
      onBack={() => navigation.goBack()}
      notice={notice}
      trailing={
        <HeaderActions>
          <IconButton icon="plus" onPress={() => navigation.push("AddMcpServer")} />
        </HeaderActions>
      }
    >
      {data ? (
        <>
          <SettingsSection>
            <SettingsRow
              title="Use MCP"
              detail="Starts the servers that are on and gives their tools to agents."
              toggle={{
                on: data.enabled,
                disabled: busy !== null,
                onToggle: () =>
                  void act(
                    "mcp",
                    async () => {
                      const failed = await setMcpEnabled(client, data, !data.enabled);
                      return failed.length > 0
                        ? { tone: "danger", text: `Didn't ${data.enabled ? "stop" : "start"}: ${failed.join(", ")}.` }
                        : undefined;
                    },
                    data.enabled ? "Stopping the servers…" : "Starting the servers…",
                  ),
              }}
            />
          </SettingsSection>
          {data.servers.length > 0 ? (
            <SettingsSection title="Servers">
              {data.servers.map((server) => (
                <SettingsRow
                  key={server.name}
                  title={server.name}
                  detail={server.pluginOwned ? "Managed by its plugin" : describeServer(server, data.enabled)}
                  onPress={() => navigation.push("McpServer", { name: server.name })}
                  toggle={
                    server.pluginOwned
                      ? undefined
                      : {
                          on: server.enabled,
                          disabled: busy !== null,
                          onToggle: () =>
                            void act(
                              server.name,
                              () => setServerEnabled(client, server, !server.enabled, data.enabled),
                              `${server.enabled ? "Stopping" : "Starting"} ${server.name}…`,
                            ),
                        }
                  }
                />
              ))}
            </SettingsSection>
          ) : (
            <SettingsNote text="No servers yet. Add one with +." />
          )}
        </>
      ) : (
        <SettingsStatus failure={failure} />
      )}
    </SettingsPage>
  );
}

export function McpServerScreen() {
  const navigation = useNavigation<ScreenNavigation<"McpServer">>();
  const { name } = useRoute<{ key: string; name: "McpServer"; params: Routes["McpServer"] }>().params;
  const { client } = useServer();
  const { data, failure, busy, notice, act } = useSettings(useCallback(() => fetchMcp(client), [client]));
  const [removing, setRemoving] = useState(false);

  const server = data?.servers.find((entry) => entry.name === name);
  if (!data || !server) {
    return (
      <SettingsPage title={name} onBack={() => navigation.goBack()}>
        <SettingsStatus failure={data ? "This server no longer exists." : failure} />
      </SettingsPage>
    );
  }

  const start = () =>
    act(
      "start",
      async () => {
        if (server.running) {
          await stopServer(client, name);
        }
        await startServer(client, name);
        return { tone: "ok", text: "It's running." };
      },
      `${server.running ? "Restarting" : "Starting"} ${name}…`,
    );

  return (
    <SettingsPage
      title={name}
      subtitle={describeServer(server, data.enabled)}
      onBack={() => navigation.goBack()}
      notice={notice}
      sheet={
        removing ? (
          <ActionSheet
            title={`Remove ${name}?`}
            message="Agents lose its tools, and its settings are deleted from the server."
            actions={[
              {
                label: "Remove server",
                destructive: true,
                onPress: () => {
                  setRemoving(false);
                  void act("remove", () => removeServer(client, server)).then((worked) => {
                    if (worked) {
                      navigation.goBack();
                    }
                  });
                },
              },
            ]}
            onClose={() => setRemoving(false)}
          />
        ) : null
      }
    >
      <SettingsSection footer={server.pluginOwned ? "A plugin added it. Switch the plugin off in Server." : null}>
        <SettingsRow title={server.target || "Unknown"} detail={server.description} detailLines={6} />
        {server.enabled && data.enabled && !server.pluginOwned ? (
          <SettingsRow title={server.running ? "Restart" : "Start"} tone="action" onPress={() => void start()} />
        ) : null}
      </SettingsSection>
      {server.tools.length > 0 ? (
        <SettingsSection title="Tools">
          {server.tools.map((tool) => (
            <SettingsRow key={tool.name} title={tool.name} detail={tool.description} detailLines={3} />
          ))}
        </SettingsSection>
      ) : null}
      {server.pluginOwned || server.builtIn ? null : (
        <SettingsSection>
          <SettingsRow
            title={busy === "remove" ? "Removing…" : "Remove this server"}
            tone="danger"
            onPress={() => setRemoving(true)}
          />
        </SettingsSection>
      )}
    </SettingsPage>
  );
}

const KINDS: Array<{ value: ServerKind; label: string }> = [
  { value: "http", label: "Address" },
  { value: "sse", label: "Address (SSE)" },
  { value: "stdio", label: "Command" },
];

export function AddMcpServerScreen() {
  const navigation = useNavigation<ScreenNavigation<"AddMcpServer">>();
  const { client } = useServer();
  const [kind, setKind] = useState<ServerKind>("http");
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [extra, setExtra] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add() {
    setSaving(true);
    setError(null);
    try {
      const current = await fetchMcp(client);
      const server = buildServer(
        { name, kind, target, extra },
        current.servers.map((entry) => entry.name),
      );
      await addServer(client, server);
      let notice: Notice = { tone: "ok", text: `${server.name} is saved. It starts when MCP is on.` };
      if (current.enabled) {
        // It's saved either way, so a failed start doesn't keep the form open.
        notice = await startServer(client, server.name).then(
          (): Notice => ({ tone: "ok", text: `${server.name} is running.` }),
          (error_: unknown): Notice => ({
            tone: "danger",
            text: `${server.name} is saved, but it didn't start: ${errorText(error_, "unknown error")}`,
          }),
        );
      }
      // Not `replace`: NitroUI's stack goes blank on the way back from a replaced screen.
      navigation.popTo("McpServers", { notice });
    } catch (error_) {
      setError(errorText(error_, "Couldn't add it."));
      setSaving(false);
    }
  }

  const command = kind === "stdio";
  return (
    <SettingsPage
      title="Add an MCP server"
      onBack={() => navigation.goBack()}
      notice={error ? { tone: "danger", text: error } : saving ? { tone: "muted", text: "Saving and starting…" } : null}
    >
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
        {KINDS.map((entry) => (
          <Pill
            key={entry.value}
            label={entry.label}
            active={kind === entry.value}
            onPress={() => setKind(entry.value)}
          />
        ))}
      </View>
      <Field label="Name" placeholder="github" onChange={setName} />
      <Field
        label={command ? "Command" : "Address"}
        placeholder={command ? "npx -y @scope/server" : "https://example.com/mcp"}
        hint={command ? "Runs on the server. Put arguments with spaces in quotes." : null}
        onChange={setTarget}
      />
      <Field
        label={command ? "Environment variables" : "Headers"}
        placeholder={command ? "API_KEY=…" : "Authorization: Bearer …"}
        hint="Optional, one per line. Saved on the server and not shown again here."
        multiline
        onChange={setExtra}
      />
      <Button
        label={saving ? "Adding…" : "Add server"}
        disabled={!name.trim() || !target.trim() || saving}
        onPress={() => void add()}
      />
      <SettingsNote text="Servers that need an account sign-in (OAuth) are set up in Argos on your computer." />
    </SettingsPage>
  );
}
