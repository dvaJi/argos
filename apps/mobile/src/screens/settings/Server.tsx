import { useCallback, useEffect, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { useServer } from "../../lib/server";
import {
  applyUpdate,
  fetchUpdateStatus,
  installTool,
  listPlugins,
  listTools,
  setPluginEnabled,
} from "../../lib/settings/system";
import type { UpdateStatus } from "../../lib/settings/system";
import { useSettings } from "../../lib/settings/useSettings";
import { ActionSheet } from "../../ui/ActionSheet";
import { SettingsPage, SettingsRow, SettingsSection, SettingsStatus } from "../../ui/SettingsPage";
import type { ScreenNavigation } from "../routes";

const INSTALL_POLL_MS = 2000;

function describeUpdate(status: UpdateStatus): string {
  if (!status.hasUpdate) {
    return status.latestVersion ? "Up to date" : "Couldn't check for updates";
  }
  return status.canSelfUpdate
    ? `v${status.latestVersion} is available`
    : `v${status.latestVersion} is available. Update it on your computer.`;
}

/** The server's version, the runtimes agents need, and plugins. */
export function ServerScreen() {
  const navigation = useNavigation<ScreenNavigation<"Server">>();
  const { client } = useServer();
  // Each part loads on its own: checking for updates waits on the internet.
  const update = useSettings(useCallback(() => fetchUpdateStatus(client), [client]));
  const tools = useSettings(useCallback(() => listTools(client), [client]));
  const plugins = useSettings(useCallback(() => listPlugins(client), [client]));
  const [confirming, setConfirming] = useState(false);

  // Installs run in the background on the server, so follow them.
  const { data: toolList, reload: reloadTools } = tools;
  useEffect(() => {
    if (!toolList?.some((tool) => tool.installing)) {
      return;
    }
    const timer = setTimeout(() => void reloadTools(), INSTALL_POLL_MS);
    return () => clearTimeout(timer);
  }, [toolList, reloadTools]);

  return (
    <SettingsPage
      title="Server"
      onBack={() => navigation.goBack()}
      notice={update.notice ?? tools.notice ?? plugins.notice}
      sheet={
        confirming ? (
          <ActionSheet
            title={`Update the server to v${update.data?.latestVersion}?`}
            message="It restarts afterwards, which stops any chat that is still working."
            actions={[
              {
                label: "Update",
                onPress: () => {
                  setConfirming(false);
                  void update.act(
                    "update",
                    async () => ({ tone: "ok", text: await applyUpdate(client) }),
                    "Updating. This can take a few minutes…",
                  );
                },
              },
            ]}
            onClose={() => setConfirming(false)}
          />
        ) : null
      }
    >
      <SettingsSection title="Version">
        {update.data ? (
          <SettingsRow title={`Argos v${update.data.currentVersion}`} detail={describeUpdate(update.data)} />
        ) : (
          <SettingsRow title="Argos" detail={update.failure ?? "Checking…"} />
        )}
        {update.data?.hasUpdate && update.data.canSelfUpdate ? (
          <SettingsRow
            title={update.busy ? "Updating…" : "Update now"}
            tone="action"
            onPress={() => {
              if (!update.busy) {
                setConfirming(true);
              }
            }}
          />
        ) : null}
        {update.data && !update.data.hasUpdate ? (
          <SettingsRow
            title="Check again"
            tone="action"
            onPress={() =>
              void update.act("check", async () => void (await fetchUpdateStatus(client, true)), "Checking…")
            }
          />
        ) : null}
      </SettingsSection>

      <SettingsSection title="Runtimes" footer="ACP agents, MCP servers and skills run on these.">
        {toolList ? (
          toolList.map((tool) => (
            <SettingsRow
              key={tool.id}
              title={tool.name}
              detail={tool.installable ? `${tool.detail}. Tap to install.` : tool.detail}
              onPress={tool.installable ? () => void tools.act(tool.id, () => installTool(client, tool.id)) : undefined}
            />
          ))
        ) : (
          <SettingsRow title={tools.failure ?? "Loading…"} />
        )}
      </SettingsSection>

      {plugins.data && plugins.data.length > 0 ? (
        <SettingsSection title="Plugins">
          {plugins.data.map((plugin) => (
            <SettingsRow
              key={plugin.id}
              title={plugin.name}
              detail={plugin.detail}
              toggle={{
                on: plugin.enabled,
                disabled: plugins.busy !== null,
                onToggle: () =>
                  void plugins.act(
                    plugin.id,
                    () => setPluginEnabled(client, plugin.id, !plugin.enabled),
                    `Switching ${plugin.name}…`,
                  ),
              }}
            />
          ))}
        </SettingsSection>
      ) : null}
      {plugins.failure ? <SettingsStatus failure={plugins.failure} /> : null}
    </SettingsPage>
  );
}
