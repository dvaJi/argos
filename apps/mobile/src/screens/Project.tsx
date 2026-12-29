import { useEffect, useMemo, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { ListDataSource, List, Text, View, useKeyboardInset, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import { buildChatRow, sameChatRow } from "../lib/chatRows";
import type { ChatRowData } from "../lib/chatRows";
import { baseName, projectKey, updateProject } from "../lib/projects";
import type { Project, ProjectPatch } from "../lib/projects";
import { useServer } from "../lib/server";
import { useConversations } from "../lib/useConversations";
import { Field } from "../ui/Field";
import { Icon } from "../ui/Icon";
import type { IconName } from "../ui/Icon";
import { Button, Pressable } from "../ui/Pressable";
import { Pill, ScreenHeader } from "../ui/ScreenHeader";
import { colors, radius, size, space, typography } from "../ui/theme";
import { ChatRow } from "./Chats";
import type { Routes, ScreenNavigation } from "./routes";

type Rows = { chat: ChatRowData; more: { loading: boolean } };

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
    defaultModel: null,
    startsInWorktree: false,
    worktrees: [],
  };

  const { conversations, loaded, hasMore, loadMore } = useConversations(client, [path, ...project.worktrees]);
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
  const rows = useMemo(
    () => conversations.map((chat) => buildChatRow(chat, agentNames.get(chat.agentId) ?? chat.agentId, "")),
    [agentNames, conversations],
  );
  const dataSource = useMemo(
    () =>
      new ListDataSource<Rows>({
        isContentEqualByType: {
          chat: (a, b) => sameChatRow(a.data, b.data),
          more: (a, b) => a.data.loading === b.data.loading,
        },
      }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData([
      ...rows.map((row) => ({ key: row.chat.id, type: "chat" as const, data: row })),
      ...(hasMore ? [{ key: "more", type: "more" as const, data: { loading: false } }] : []),
    ]);
  }, [dataSource, rows, hasMore]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      chat: ({ item }) => (
        <ChatRow
          row={item.data}
          onOpen={() =>
            navigation.push("Chat", {
              sessionId: item.data.chat.id,
              title: item.data.chat.title,
              agentName: item.data.agentName,
              projectDir: item.data.chat.projectDir,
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
    [navigation, loadMore],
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
          <>
            <Button
              label="New chat in this project"
              onPress={() => navigation.push("Chat", { sessionId: null, projectDir: project.path })}
            />
            <View layout={{ flexDirection: "row", gap: space.sm }}>
              <ToolButton
                icon="gitBranch"
                label="Changes"
                onPress={() => navigation.push("Changes", { root: project.path, name: project.name })}
              />
              <ToolButton
                icon="folder"
                label="Files"
                onPress={() => navigation.push("Files", { root: project.path, path: project.path, name: project.name })}
              />
              <ToolButton
                icon="terminal"
                label="Terminal"
                onPress={() => navigation.push("Terminal", { cwd: project.path, name: project.name })}
              />
            </View>
          </>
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

/** A square shortcut to one of the project's tools. */
function ToolButton({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      layout={{ flex: 1, paddingVertical: space.md, alignItems: "center", gap: space.xs, borderWidth: 1 }}
      style={{ cornerRadius: radius.md, background: colors.surface, borderColor: colors.border }}
    >
      <Icon name={icon} size={size.icon.md} color={colors.text} />
      <Text {...typography.footnote} color={colors.textMuted} textAlign="center" layout={{ alignSelf: "stretch" }}>
        {label}
      </Text>
    </Pressable>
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
