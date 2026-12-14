import { useCallback, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";
import { useServer } from "../../lib/server";
import {
  addManualAcpAgent,
  describeAcpAgent,
  fetchAcp,
  installAcpAgent,
  removeAcpAgent,
  repairAcpAgent,
  setAcpAgentEnabled,
  setAcpEnabled,
  updateAcpAgent,
} from "../../lib/settings/agents";
import type { AcpAgent, ChatsPlan } from "../../lib/settings/agents";
import { useSettings } from "../../lib/settings/useSettings";
import type { Notice } from "../../lib/settings/useSettings";
import { ActionSheet } from "../../ui/ActionSheet";
import type { SheetAction } from "../../ui/ActionSheet";
import { Field } from "../../ui/Field";
import { RemoveAgentSheet } from "../../ui/RemoveAgentSheet";
import { HeaderActions, IconButton } from "../../ui/ScreenHeader";
import { SettingsPage, SettingsRow, SettingsSection, SettingsStatus } from "../../ui/SettingsPage";
import { space } from "../../ui/theme";
import type { ScreenNavigation } from "../routes";

type Sheet = { kind: "actions" | "remove"; agent: AcpAgent } | { kind: "add" };

export function AcpAgentsScreen() {
  const navigation = useNavigation<ScreenNavigation<"AcpAgents">>();
  const { client, refreshAgents } = useServer();
  const { data, failure, busy, notice, act } = useSettings(useCallback(() => fetchAcp(client), [client]));
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [query, setQuery] = useState("");

  /** Changes what new chats offer, so the chat screens reload their agents too. */
  const change = (id: string, task: () => Promise<Notice | void>, pending?: string) => {
    setSheet(null);
    void act(
      id,
      async () => {
        const result = await task();
        await refreshAgents();
        return result;
      },
      pending,
    );
  };
  const run = (agent: AcpAgent, verb: string, done: string, task: () => Promise<void>) =>
    change(
      agent.id,
      async () => {
        await task();
        return { tone: "ok", text: `${agent.name} ${done}.` };
      },
      `${verb} ${agent.name}. This can take a few minutes…`,
    );

  const actionsFor = (agent: AcpAgent): Array<SheetAction> => {
    const install = () => run(agent, "Installing", "is installed and on", () => installAcpAgent(client, agent.id));
    const remove: SheetAction = {
      label: agent.manual ? "Remove" : "Uninstall",
      destructive: true,
      onPress: () => setSheet({ kind: "remove", agent }),
    };
    if (agent.manual) {
      return [remove];
    }
    if (agent.status !== "installed") {
      return [
        {
          label: agent.status === "error" ? "Try again" : "Install",
          disabled: agent.status === "installing",
          onPress: install,
        },
      ];
    }
    return [
      ...(agent.updateAvailable
        ? [
            {
              label: `Update to v${agent.latestVersion}`,
              onPress: () => run(agent, "Updating", "is up to date", () => updateAcpAgent(client, agent.id)),
            },
          ]
        : []),
      {
        label: "Repair",
        detail: "Installs it again.",
        onPress: () => run(agent, "Repairing", "is repaired", () => repairAcpAgent(client, agent.id)),
      },
      remove,
    ];
  };

  const needle = query.trim().toLowerCase();
  const agents = data?.agents ?? [];
  const installed = agents.filter((agent) => agent.status === "installed");
  const available = agents.filter((agent) => agent.status !== "installed" && agent.name.toLowerCase().includes(needle));

  return (
    <SettingsPage
      title="ACP agents"
      onBack={() => navigation.goBack()}
      notice={notice}
      trailing={
        <HeaderActions>
          <IconButton
            icon="plus"
            onPress={() => {
              setName("");
              setCommand("");
              setSheet({ kind: "add" });
            }}
          />
        </HeaderActions>
      }
      sheet={
        sheet?.kind === "actions" ? (
          <ActionSheet
            title={sheet.agent.name}
            message={describeAcpAgent(sheet.agent)}
            // One job at a time: installs share files on the server.
            actions={actionsFor(sheet.agent).map((action) => (busy ? { ...action, disabled: true } : action))}
            onClose={() => setSheet(null)}
          />
        ) : sheet?.kind === "remove" ? (
          <RemoveAgentSheet
            agent={sheet.agent}
            verb={sheet.agent.manual ? "Remove" : "Uninstall"}
            onClose={() => setSheet(null)}
            onRemove={(plan: ChatsPlan) =>
              change(sheet.agent.id, () => removeAcpAgent(client, sheet.agent, plan), `Removing ${sheet.agent.name}…`)
            }
          />
        ) : sheet?.kind === "add" ? (
          <ActionSheet
            title="Add an agent by command"
            message="For an ACP agent that is already on the server and isn't in the list."
            actions={[
              {
                label: "Add",
                disabled: !name.trim() || !command.trim() || busy !== null,
                onPress: () => change("add", () => addManualAcpAgent(client, name, command)),
              },
            ]}
            onClose={() => setSheet(null)}
          >
            <View layout={{ gap: space.md }}>
              <Field label="Name" placeholder="My agent" onChange={setName} />
              <Field label="Command" placeholder="my-agent --acp" onChange={setCommand} />
            </View>
          </ActionSheet>
        ) : null
      }
    >
      {data ? (
        <>
          <SettingsSection>
            <SettingsRow
              title="Use ACP agents"
              detail="Coding agents that run on the server with their own sign-in."
              toggle={{
                on: data.enabled,
                disabled: busy !== null,
                onToggle: () => change("acp", () => setAcpEnabled(client, !data.enabled)),
              }}
            />
          </SettingsSection>
          {installed.length > 0 ? (
            <SettingsSection title="Installed">
              {installed.map((agent) => (
                <SettingsRow
                  key={agent.id}
                  title={agent.name}
                  detail={describeAcpAgent(agent)}
                  onPress={() => setSheet({ kind: "actions", agent })}
                  toggle={{
                    on: agent.enabled,
                    disabled: busy !== null || !data.enabled,
                    onToggle: () => change(agent.id, () => setAcpAgentEnabled(client, agent, !agent.enabled)),
                  }}
                />
              ))}
            </SettingsSection>
          ) : null}
          <Field label="Find an agent" placeholder="Name" onChange={setQuery} />
          {available.length > 0 ? (
            <SettingsSection title="Available">
              {available.map((agent) => (
                <SettingsRow
                  key={agent.id}
                  title={agent.name}
                  detail={describeAcpAgent(agent)}
                  onPress={() => setSheet({ kind: "actions", agent })}
                />
              ))}
            </SettingsSection>
          ) : null}
        </>
      ) : (
        <SettingsStatus failure={failure} />
      )}
    </SettingsPage>
  );
}
