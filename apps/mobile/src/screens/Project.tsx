import { useEffect, useMemo, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { createListDataSource, List, Text, View, useKeyboardInset, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import { baseName, projectKey, updateProject } from "../lib/projects";
import type { Project, ProjectPatch } from "../lib/projects";
import { useServer } from "../lib/server";
import { useConversations } from "../lib/useConversations";
import type { Conversation } from "../lib/useConversations";
import { Field } from "../ui/Field";
import { Button, Pressable } from "../ui/Pressable";
import { Pill, ScreenHeader } from "../ui/ScreenHeader";
import { colors, radius, space, typography } from "../ui/theme";
import { ChatRow } from "./Chats";
import type { Routes, ScreenNavigation } from "./routes";

type Rows = { chat: Conversation; more: { loading: boolean } };

/** One project: its chats, a new chat in it, and its name, pin and archive settings. */
export function ProjectScreen() {
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const navigation = useNavigation<ScreenNavigation<"Project">>();
  const route = useRoute<{ key: string; name: "Project"; params: Routes["Project"] }>();
  const { client, agents, projects, refreshProjects } = useServer();
  const { path } = route.params;

  const key = projectKey(path);
  const project: Project = projects.find((candidate) => candidate.key === key) ?? {
    path,
    key,
    name: route.params.name ?? baseName(path),
    customName: null,
    pinned: false,
    archived: false,
    chatCount: 0,
    lastUsedAt: 0,
  };

  const { conversations, loaded, hasMore, loadMore } = useConversations(client, path);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(patch: ProjectPatch) {
    setSaving(true);
    setError(null);
    try {
      await updateProject(client, project.path, patch);
      await refreshProjects();
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Couldn't save the project.");
    }
    setSaving(false);
  }

  const agentNames = useMemo(() => new Map(agents.map((agent) => [agent.id, agent.name])), [agents]);
  const dataSource = useMemo(
    () => createListDataSource<Rows>({ isContentEqualByType: { chat: (a, b) => a.data === b.data } }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData([
      ...conversations.map((chat) => ({ key: chat.id, type: "chat" as const, data: chat })),
      ...(hasMore ? [{ key: "more", type: "more" as const, data: { loading: false } }] : []),
    ]);
  }, [dataSource, conversations, hasMore]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      chat: ({ item }) => (
        <ChatRow
          chat={item.data}
          agentName={agentNames.get(item.data.agentId) ?? item.data.agentId}
          projectName=""
          onOpen={() =>
            navigation.push("Chat", {
              sessionId: item.data.id,
              title: item.data.title,
              agentName: agentNames.get(item.data.agentId),
              projectDir: item.data.projectDir,
            })
          }
        />
      ),
      more: () => (
        <Pressable onPress={() => void loadMore()} layout={{ padding: space.lg, alignItems: "center" }}>
          <Text {...typography.callout} color={colors.textMuted}>
            Look through older chats
          </Text>
        </Pressable>
      ),
    }),
    [agentNames, navigation, loadMore],
  );

  return (
    <View layout={{ flex: 1, paddingBottom: keyboardInset }} style={{ background: colors.background }}>
      <ScreenHeader
        title={project.name}
        subtitle={project.archived ? "Archived" : project.pinned ? "Pinned" : null}
        onBack={() => navigation.goBack()}
        trailing={<Pill label={editing ? "Done" : "Edit"} onPress={() => setEditing((open) => !open)} />}
      />

      <View layout={{ paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.md }}>
        <Text {...typography.footnote} color={colors.textFaint} numberOfLines={2}>
          {project.path}
        </Text>
        {editing ? (
          <EditPanel project={project} saving={saving} onSave={(patch) => void save(patch)} />
        ) : (
          <Button
            label="New chat in this project"
            onPress={() => navigation.push("Chat", { sessionId: null, projectDir: project.path })}
          />
        )}
        {error ? (
          <Text {...typography.subhead} color={colors.danger}>
            {error}
          </Text>
        ) : null}
      </View>

      {loaded && conversations.length === 0 && !hasMore ? (
        <Text
          {...typography.callout}
          color={colors.textMuted}
          layout={{ paddingHorizontal: space.lg, paddingTop: space.lg }}
        >
          No chats in this project yet.
        </Text>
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

function EditPanel({
  project,
  saving,
  onSave,
}: {
  project: Project;
  saving: boolean;
  onSave: (patch: ProjectPatch) => void;
}) {
  const [name, setName] = useState(project.customName ?? "");
  const nameChanged = name.trim() !== (project.customName ?? "");

  return (
    <View layout={{ padding: space.lg, gap: space.md }} style={{ cornerRadius: radius.md, background: colors.surface }}>
      <Field
        label="Name"
        defaultValue={project.customName ?? ""}
        placeholder={baseName(project.path)}
        hint="Leave empty to use the folder name."
        onChange={setName}
      />
      <Button
        label={saving ? "Saving…" : "Save name"}
        disabled={saving || !nameChanged}
        onPress={() => onSave({ name: name.trim() || null })}
      />
      <View layout={{ flexDirection: "row", gap: space.sm }}>
        <Pill
          label={project.pinned ? "Unpin" : "Pin to top"}
          disabled={saving}
          onPress={() => onSave({ pinned: !project.pinned })}
        />
        <Pill
          label={project.archived ? "Unarchive" : "Archive"}
          disabled={saving}
          onPress={() => onSave({ archived: !project.archived })}
        />
      </View>
      <Text {...typography.footnote} color={colors.textFaint}>
        Archiving hides the project from lists. Its folder and chats stay on the server.
      </Text>
    </View>
  );
}
