import { useEffect, useMemo, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { createListDataSource, List, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import type { Project } from "../lib/projects";
import { useServer } from "../lib/server";
import { Pressable } from "../ui/Pressable";
import { Pill, ScreenHeader } from "../ui/ScreenHeader";
import { colors, space, typography } from "../ui/theme";
import { relativeTime } from "./Chats";
import type { ScreenNavigation } from "./routes";

type Rows = { project: Project; archivedToggle: { open: boolean; count: number } };

/** Every project on the server: pinned first, archived ones behind a toggle. */
export function ProjectsScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<ScreenNavigation<"Projects">>();
  const { projects, refreshProjects } = useServer();
  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  const active = useMemo(() => projects.filter((project) => !project.archived), [projects]);
  const archived = useMemo(() => projects.filter((project) => project.archived), [projects]);

  const dataSource = useMemo(
    () =>
      createListDataSource<Rows>({
        isContentEqualByType: {
          project: (a, b) => a.data === b.data,
          archivedToggle: (a, b) => a.data.open === b.data.open && a.data.count === b.data.count,
        },
      }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    const row = (project: Project) => ({ key: project.key, type: "project" as const, data: project });
    dataSource.replaceData([
      ...active.map(row),
      ...(archived.length > 0
        ? [
            {
              key: "archived-toggle",
              type: "archivedToggle" as const,
              data: { open: showArchived, count: archived.length },
            },
          ]
        : []),
      ...(showArchived ? archived.map(row) : []),
    ]);
  }, [dataSource, active, archived, showArchived]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      project: ({ item }) => (
        <ProjectRow
          project={item.data}
          onOpen={() => navigation.push("Project", { path: item.data.path, name: item.data.name })}
        />
      ),
      archivedToggle: ({ item }) => (
        <Pressable
          onPress={() => setShowArchived((open) => !open)}
          layout={{ paddingHorizontal: space.lg, paddingVertical: space.md }}
        >
          <Text {...typography.subhead} color={colors.textMuted}>
            {item.data.open ? "Hide archived" : `Show archived (${item.data.count})`}
          </Text>
        </Pressable>
      ),
    }),
    [navigation],
  );

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader
        title="Projects"
        onBack={() => navigation.goBack()}
        trailing={<Pill label="Add project" active onPress={() => navigation.push("AddProject")} />}
      />
      {projects.length === 0 ? (
        <View layout={{ flex: 1, justifyContent: "center", alignItems: "center", padding: space.xl, gap: space.md }}>
          <Text {...typography.title} fontWeight="semibold" color={colors.text}>
            No projects yet
          </Text>
          <Text {...typography.callout} color={colors.textMuted} textAlign="center">
            Clone a repository, create a folder, or add one that's already on your server.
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

function ProjectRow({ project, onOpen }: { project: Project; onOpen: () => void }) {
  const details = [
    project.pinned ? "Pinned" : "",
    project.chatCount === 1 ? "1 chat" : project.chatCount > 1 ? `${project.chatCount} chats` : "No chats",
    project.lastUsedAt ? relativeTime(project.lastUsedAt) : "",
  ].filter(Boolean);
  return (
    <Pressable onPress={onOpen} layout={{ paddingHorizontal: space.lg, paddingVertical: space.md, gap: 4 }}>
      <Text
        {...typography.body}
        fontWeight="medium"
        color={project.archived ? colors.textMuted : colors.text}
        numberOfLines={1}
      >
        {project.name}
      </Text>
      <Text {...typography.footnote} color={colors.textMuted} numberOfLines={1}>
        {details.join(" · ")}
      </Text>
      <Text {...typography.caption} color={colors.textFaint} numberOfLines={1}>
        {project.path}
      </Text>
    </Pressable>
  );
}
