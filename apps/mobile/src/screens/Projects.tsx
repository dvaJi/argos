import { useEffect, useMemo, useState } from "react";
import { ListDataSource, List, Text, View } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import type { Project } from "../lib/projects";
import { useServer } from "../lib/server";
import { relativeTime } from "../lib/time";
import { Pressable } from "../ui/Pressable";
import { Pill } from "../ui/ScreenHeader";
import { EmptyState, LoadingRows, RowTile } from "../ui/ListParts";
import { TabHeader } from "../ui/TabHeader";
import { colors, space, typography } from "../ui/theme";
import { useHomeNavigation } from "./useHomeNavigation";

type Rows = { project: Project; archivedToggle: { open: boolean; count: number } };

/** Every project on the server: pinned first, archived ones behind a toggle. */
export function ProjectsScreen() {
  const { stack: navigation } = useHomeNavigation<"Projects">();
  const { projects, projectsLoaded, refreshProjects } = useServer();
  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  const active = useMemo(() => projects.filter((project) => !project.archived), [projects]);
  const archived = useMemo(() => projects.filter((project) => project.archived), [projects]);

  const dataSource = useMemo(
    () =>
      new ListDataSource<Rows>({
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
      <TabHeader
        title="Projects"
        trailing={<Pill label="Add project" active onPress={() => navigation.push("AddProject")} />}
      />
      {!projectsLoaded ? (
        <LoadingRows />
      ) : projects.length === 0 ? (
        <EmptyState
          picture={<RowTile icon="folder" />}
          title="No projects yet"
          text="Clone a repository, create a folder, or add one that's already on your server."
        />
      ) : (
        <List
          dataSource={dataSource}
          renderers={renderers}
          contentPadding={{ bottom: space.lg }}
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
    <Pressable
      onPress={onOpen}
      layout={{
        paddingHorizontal: space.lg,
        paddingVertical: space.md,
        flexDirection: "row",
        alignItems: "center",
        gap: space.md,
      }}
    >
      <RowTile icon="folder" project={project.name} />
      <View layout={{ flex: 1, gap: 2 }}>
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
      </View>
    </Pressable>
  );
}
