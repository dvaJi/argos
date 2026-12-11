import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { artifactKey } from "../lib/artifacts";
import { useServer } from "../lib/server";
import { Icon } from "../ui/Icon";
import type { IconName } from "../ui/Icon";
import { Pressable } from "../ui/Pressable";
import { ScreenHeader } from "../ui/ScreenHeader";
import { colors, radius, size, space, typography } from "../ui/theme";
import { WORKSPACE_SECTIONS } from "../workspace/registry";
import type { WorkspaceSectionContext, WorkspaceSectionId } from "../workspace/types";
import type { Routes, ScreenNavigation } from "./routes";

type Header = { title: string | null; subtitle: string | null };

/**
 * Full-screen workspace surface. Sections are registered in `workspace/registry.tsx`;
 * this screen only owns the active section, the header and back handling, so future
 * Changes/Files/Browser/Terminal views plug in without changing navigation.
 */
export function WorkspaceScreen() {
  const navigation = useNavigation<ScreenNavigation<"Workspace">>();
  const route = useRoute<{ key: string; name: "Workspace"; params: Routes["Workspace"] }>();
  const { client } = useServer();
  const { sessionId = null, root = null, section, artifactId = null, initialArtifact = null } = route.params;

  const available = useMemo(
    () => WORKSPACE_SECTIONS.filter((candidate) => candidate.isAvailable({ sessionId, root })),
    [sessionId, root],
  );
  const [activeId, setActiveId] = useState<WorkspaceSectionId>(() => {
    const requested = available.find((candidate) => candidate.id === section);
    return (requested ?? available[0])?.id ?? "artifacts";
  });
  const active = available.find((candidate) => candidate.id === activeId) ?? available[0];

  const [header, setHeader] = useState<Header>({ title: null, subtitle: null });
  const [backHandler, setBackHandler] = useState<{ handler: (() => boolean) | null }>({ handler: null });

  const setSectionHeader = useCallback((title: string | null, subtitle: string | null = null) => {
    setHeader({ title, subtitle });
  }, []);
  const registerBackHandler = useCallback((handler: (() => boolean) | null) => {
    setBackHandler({ handler });
  }, []);

  const context = useMemo<WorkspaceSectionContext>(
    () => ({
      client,
      sessionId,
      root,
      initialItem: artifactId ?? (initialArtifact ? artifactKey(initialArtifact) : null),
      seedArtifact: initialArtifact,
      setHeader: setSectionHeader,
      setBackHandler: registerBackHandler,
    }),
    [client, sessionId, root, artifactId, initialArtifact, setSectionHeader, registerBackHandler],
  );

  const switchSection = (id: WorkspaceSectionId) => {
    if (id === active?.id) {
      return;
    }
    setHeader({ title: null, subtitle: null });
    setBackHandler({ handler: null });
    setActiveId(id);
  };

  // Hardware back goes through the section first (detail → list), then pops.
  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if (backHandler.handler?.()) {
          event.preventDefault();
        }
      }),
    [navigation, backHandler],
  );

  const goBack = () => {
    if (backHandler.handler?.()) {
      return;
    }
    navigation.goBack();
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader title={header.title ?? active?.label ?? "Workspace"} subtitle={header.subtitle} onBack={goBack} />
      {available.length > 1 ? (
        <View
          layout={{
            flexDirection: "row",
            gap: space.sm,
            paddingHorizontal: space.lg,
            paddingBottom: space.md,
          }}
        >
          {available.map((candidate) => (
            <SectionTab
              key={candidate.id}
              icon={candidate.icon}
              label={candidate.label}
              active={candidate.id === active?.id}
              onPress={() => switchSection(candidate.id)}
            />
          ))}
        </View>
      ) : null}
      {active ? (
        <View layout={{ flex: 1 }}>{active.render(context)}</View>
      ) : (
        <Text {...typography.callout} color={colors.textMuted} textAlign="center" layout={{ padding: space.xl }}>
          Nothing to show here yet.
        </Text>
      )}
    </View>
  );
}

function SectionTab({
  icon,
  label,
  active,
  onPress,
}: {
  icon: IconName;
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: space.xs,
        paddingHorizontal: space.md,
        paddingVertical: space.sm,
        borderWidth: 1,
      }}
      style={{
        cornerRadius: radius.pill,
        background: active ? colors.accent : colors.surface,
        borderColor: active ? colors.accent : colors.border,
      }}
    >
      <Icon name={icon} size={size.icon.sm} color={active ? colors.accentText : colors.textMuted} />
      <Text
        {...typography.subhead}
        fontWeight={active ? "semibold" : "regular"}
        color={active ? colors.accentText : colors.textMuted}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}
