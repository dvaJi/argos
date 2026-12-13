import { useCallback, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";
import { useServer } from "../../lib/server";
import {
  createArgosAgent,
  deleteArgosAgent,
  listArgosAgents,
  toggleAgentServer,
  updateArgosAgent,
} from "../../lib/settings/agents";
import type { ArgosAgentPatch } from "../../lib/settings/agents";
import { fetchMcp } from "../../lib/settings/mcp";
import { listProviders } from "../../lib/settings/providers";
import { useSettings } from "../../lib/settings/useSettings";
import { ActionSheet } from "../../ui/ActionSheet";
import { Field } from "../../ui/Field";
import { Button } from "../../ui/Pressable";
import { RemoveAgentSheet } from "../../ui/RemoveAgentSheet";
import { HeaderActions, IconButton } from "../../ui/ScreenHeader";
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

export function ArgosAgentsScreen() {
  const navigation = useNavigation<ScreenNavigation<"ArgosAgents">>();
  const { client, refreshAgents } = useServer();
  const { data, failure, busy, notice, act } = useSettings(useCallback(() => listArgosAgents(client), [client]));
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");

  const create = () => {
    setAdding(false);
    void act("create", async () => {
      const agent = await createArgosAgent(client, name, description);
      await refreshAgents();
      navigation.push("ArgosAgent", { agentId: agent.id, name: agent.name });
    });
  };

  return (
    <SettingsPage
      title="Argos agents"
      onBack={() => navigation.goBack()}
      notice={notice}
      trailing={
        <HeaderActions>
          <IconButton
            icon="plus"
            onPress={() => {
              setName("");
              setDescription("");
              setAdding(true);
            }}
          />
        </HeaderActions>
      }
      sheet={
        adding ? (
          <ActionSheet
            title="New agent"
            actions={[{ label: "Create", disabled: !name.trim() || busy !== null, onPress: create }]}
            onClose={() => setAdding(false)}
          >
            <View layout={{ gap: space.md }}>
              <Field label="Name" placeholder="Reviewer" onChange={setName} />
              <Field label="Description" placeholder="Optional" onChange={setDescription} />
            </View>
          </ActionSheet>
        ) : null
      }
    >
      {data ? (
        <SettingsSection footer="An agent that is off doesn't show up for new chats.">
          {data.map((agent) => (
            <SettingsRow
              key={agent.id}
              title={agent.name}
              detail={agent.description || (agent.builtIn ? "Built in" : null)}
              onPress={() => navigation.push("ArgosAgent", { agentId: agent.id, name: agent.name })}
              toggle={
                agent.builtIn
                  ? undefined
                  : {
                      on: agent.enabled,
                      disabled: busy !== null,
                      onToggle: () =>
                        void act(agent.id, async () => {
                          await updateArgosAgent(client, agent.id, { enabled: !agent.enabled });
                          await refreshAgents();
                        }),
                    }
              }
            />
          ))}
        </SettingsSection>
      ) : (
        <SettingsStatus failure={failure} />
      )}
    </SettingsPage>
  );
}

type Draft = { name?: string; description?: string; systemPrompt?: string };

export function ArgosAgentScreen() {
  const navigation = useNavigation<ScreenNavigation<"ArgosAgent">>();
  const { agentId, name } = useRoute<{ key: string; name: "ArgosAgent"; params: Routes["ArgosAgent"] }>().params;
  const { client, refreshAgents } = useServer();
  const { data, failure, busy, notice, act } = useSettings(
    useCallback(async () => {
      const [agents, mcp, providers] = await Promise.all([
        listArgosAgents(client),
        fetchMcp(client),
        listProviders(client),
      ]);
      const agent = agents.find((entry) => entry.id === agentId) ?? null;
      const provider = providers.find((entry) => entry.id === agent?.model?.providerId);
      return { agent, servers: mcp.servers, providerName: provider?.name ?? agent?.model?.providerId };
    }, [client, agentId]),
  );
  const [draft, setDraft] = useState<Draft>({});
  const [removing, setRemoving] = useState(false);

  const agent = data?.agent;
  if (!agent) {
    return (
      <SettingsPage title={name} onBack={() => navigation.goBack()}>
        <SettingsStatus failure={data ? "This agent no longer exists." : failure} />
      </SettingsPage>
    );
  }

  const changes: ArgosAgentPatch = {
    ...(draft.name?.trim() && draft.name.trim() !== agent.name && { name: draft.name.trim() }),
    ...(draft.description !== undefined &&
      draft.description.trim() !== agent.description && { description: draft.description.trim() }),
    ...(draft.systemPrompt !== undefined &&
      draft.systemPrompt !== agent.systemPrompt && { config: { systemPrompt: draft.systemPrompt } }),
  };
  const dirty = Object.keys(changes).length > 0;
  const nameMissing = draft.name !== undefined && !draft.name.trim();
  const update = (id: string, patch: ArgosAgentPatch, done?: string) =>
    void act(id, async () => {
      await updateArgosAgent(client, agentId, patch);
      await refreshAgents();
      return done ? { tone: "ok", text: done } : undefined;
    });

  const names = data.servers.map((server) => server.name);
  // A server that is off everywhere only matters here when this agent lists it.
  const servers = data.servers.filter((server) => server.enabled || agent.mcpServers?.includes(server.name));
  return (
    <SettingsPage
      title={agent.name}
      subtitle={agent.builtIn ? "Built in" : null}
      onBack={() => navigation.goBack()}
      notice={notice}
      sheet={
        removing ? (
          <RemoveAgentSheet
            agent={agent}
            verb="Delete"
            onClose={() => setRemoving(false)}
            onRemove={(plan) => {
              setRemoving(false);
              void act("remove", () => deleteArgosAgent(client, agentId, plan), "Deleting…").then(async (worked) => {
                await refreshAgents();
                if (worked) {
                  navigation.goBack();
                }
              });
            }}
          />
        ) : null
      }
    >
      <SettingsSection title="About">
        <SettingsForm>
          <Field
            label="Name"
            defaultValue={agent.name}
            hint={nameMissing ? "An agent needs a name." : null}
            onChange={(text) => setDraft((current) => ({ ...current, name: text }))}
          />
          <Field
            label="Description"
            placeholder="Optional"
            defaultValue={agent.description}
            onChange={(text) => setDraft((current) => ({ ...current, description: text }))}
          />
          <Field
            label="Instructions"
            placeholder="How this agent should work"
            multiline
            defaultValue={agent.systemPrompt}
            onChange={(text) => setDraft((current) => ({ ...current, systemPrompt: text }))}
          />
          <Button
            label={busy === "save" ? "Saving…" : "Save"}
            disabled={!dirty || nameMissing || busy !== null}
            onPress={() => update("save", changes, "Saved. New messages use it.")}
          />
        </SettingsForm>
      </SettingsSection>

      <SettingsSection title="Default model" footer="For new chats with this agent.">
        <SettingsRow
          title={agent.model?.modelId ?? "The server's default"}
          detail={data.providerName}
          onPress={() =>
            navigation.push("Model", { sessionId: null, agentType: "argos", current: agent.model, agentId })
          }
        />
        {agent.model ? (
          <SettingsRow
            title="Use the server's default"
            tone="action"
            onPress={() => update("model", { config: { defaultModelPreset: null } })}
          />
        ) : null}
      </SettingsSection>

      {servers.length > 0 ? (
        <SettingsSection
          title="MCP servers"
          footer={
            agent.mcpServers
              ? "Only the ones that are on. New servers stay off for this agent."
              : "All of them, including servers added later."
          }
        >
          {servers.map((server) => (
            <SettingsRow
              key={server.name}
              title={server.name}
              detail={server.enabled ? null : "Off in MCP servers"}
              toggle={{
                on: agent.mcpServers?.includes(server.name) ?? true,
                disabled: busy !== null,
                onToggle: () =>
                  update(`mcp-${server.name}`, {
                    config: { enabledMcpServerIds: toggleAgentServer(agent.mcpServers, names, server.name) },
                  }),
              }}
            />
          ))}
        </SettingsSection>
      ) : null}

      {agent.builtIn ? null : (
        <SettingsSection>
          <SettingsRow title="Delete this agent" tone="danger" onPress={() => setRemoving(true)} />
        </SettingsSection>
      )}
      <SettingsNote text="Skills, built-in tools, memory and subagents are set up in Argos on your computer." />
    </SettingsPage>
  );
}
