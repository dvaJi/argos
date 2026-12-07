import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import {
  createListDataSource,
  List,
  Text,
  TextInput,
  View,
  useKeyboardInset,
  useSafeAreaInsets,
} from "nitro-ui-renderer";
import type { ListRenderers, TextInputRef } from "nitro-ui-renderer";
import { DEFAULT_AGENT_ID } from "../lib/agents";
import type { AgentSummary } from "../lib/agents";
import { pendingInteractions } from "../lib/chatModel";
import type { ChatMessage } from "../lib/chatModel";
import { baseName, projectKey, projectLabel } from "../lib/projects";
import type { Project } from "../lib/projects";
import { useServer } from "../lib/server";
import { useArgosChat } from "../lib/useArgosChat";
import type { NewChatOptions } from "../lib/useArgosChat";
import { ConnectionBanner } from "../ui/ConnectionBanner";
import { Icon } from "../ui/Icon";
import { ElicitationPanel } from "../ui/InteractionCard";
import { MessageRow } from "../ui/MessageRow";
import { Pressable } from "../ui/Pressable";
import { HeaderActions, IconButton, Pill, ScreenHeader } from "../ui/ScreenHeader";
import { colors, radius, size, space, typography } from "../ui/theme";
import type { Routes, ScreenNavigation } from "./routes";

type Rows = {
  message: { message: ChatMessage; expanded: ReadonlyArray<string> };
  older: { loading: boolean };
};
const NONE_OPEN: ReadonlyArray<string> = [];
const OLDER_KEY = "load-older";

const SUGGESTIONS = ["What can you do?", "Summarize what I worked on today", "Draft a short status update"];

export function ChatScreen() {
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const navigation = useNavigation<ScreenNavigation<"Chat">>();
  const route = useRoute<{ key: string; name: "Chat"; params: Routes["Chat"] }>();
  const { client, agents, projects } = useServer();

  // New-chat choices; fixed once the first message creates the session.
  const [agentId, setAgentId] = useState(DEFAULT_AGENT_ID);
  const [askBeforeChanges, setAskBeforeChanges] = useState(false);
  const [projectDir, setProjectDir] = useState<string | null>(route.params.projectDir ?? null);
  const agent = agents.find((candidate) => candidate.id === agentId) ?? null;
  const options = useMemo<NewChatOptions>(
    () => ({ agent, askBeforeChanges, projectDir }),
    [agent, askBeforeChanges, projectDir],
  );

  const {
    sessionId,
    info,
    messages,
    error,
    busy,
    sending,
    send,
    redirect,
    stop,
    respond,
    hasOlder,
    loadingOlder,
    loadOlder,
  } = useArgosChat(client, route.params.sessionId, options);
  // Prompts answered outside the list: a typed answer goes through the composer, a form docks above it.
  const pending = pendingInteractions(messages);
  const textPrompt = pending.findLast((entry) => entry.interaction.allowCustom) ?? null;
  const formPrompt = pending.find((entry) => entry.interaction.elicitation) ?? null;
  const permissionPending = pending.some((entry) => entry.interaction.kind === "permission");
  // A question or request the composer can't answer (options only, or an unreadable form): steering
  // past it would leave the agent blocked, so the composer waits, like the desktop.
  const unanswerable = pending.some((entry) => entry.interaction.kind !== "permission") && !textPrompt && !formPrompt;
  const [draft, setDraft] = useState("");
  const inputRef = useRef<TextInputRef>(null);
  const isNew = sessionId === null && messages.length === 0;

  // Open tool groups, by message id. Lives here because list cells are recycled.
  const [expanded, setExpanded] = useState<Record<string, ReadonlyArray<string>>>({});
  const toggleGroup = useCallback((messageId: string, index: string) => {
    setExpanded((current) => {
      const open = current[messageId] ?? [];
      return {
        ...current,
        [messageId]: open.includes(index) ? open.filter((entry) => entry !== index) : [...open, index],
      };
    });
  }, []);

  const dataSource = useMemo(
    () =>
      createListDataSource<Rows>({
        isContentEqualByType: {
          message: (a, b) => a.data.message === b.data.message && a.data.expanded === b.data.expanded,
          older: (a, b) => a.data.loading === b.data.loading,
        },
      }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    const rows = messages.map((message) => ({
      key: message.id,
      type: "message" as const,
      data: { message, expanded: expanded[message.id] ?? NONE_OPEN },
    }));
    dataSource.replaceData(
      hasOlder ? [{ key: OLDER_KEY, type: "older" as const, data: { loading: loadingOlder } }, ...rows] : rows,
    );
  }, [dataSource, messages, expanded, hasOlder, loadingOlder]);

  // The list follows the newest message, except right after loading earlier ones: then the
  // message that was on top stays on top until a new message arrives.
  const last = messages.at(-1);
  const [heldAnchor, setHeldAnchor] = useState<{ key: string; whileLast: string | undefined } | null>(null);
  const anchorItem =
    heldAnchor && heldAnchor.whileLast === last?.id
      ? { type: "message" as const, key: heldAnchor.key, alignment: 0 }
      : last
        ? { type: "message" as const, key: last.id, alignment: 1 }
        : undefined;

  const showOlder = useCallback(async () => {
    const lastId = last?.id;
    const previousFirst = await loadOlder();
    if (previousFirst) {
      setHeldAnchor({ key: previousFirst, whileLast: lastId });
    }
  }, [last?.id, loadOlder]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      message: ({ item }) => (
        <MessageRow
          message={item.data.message}
          expanded={item.data.expanded}
          onToggleGroup={(index) => toggleGroup(item.data.message.id, index)}
          onRespond={(interaction, response) => void respond(item.data.message.id, interaction, response)}
        />
      ),
      older: ({ item }) => <OlderRow loading={item.data.loading} onPress={() => void showOlder()} />,
    }),
    [respond, showOlder, toggleGroup],
  );

  const text = draft.trim();
  /** What the round button does now. */
  const action: "send" | "answer" | "redirect" | "stop" | "idle" = text
    ? textPrompt
      ? "answer"
      : formPrompt || unanswerable
        ? "idle"
        : busy
          ? sessionId && !sending
            ? "redirect"
            : "idle"
          : "send"
    : busy
      ? "stop"
      : "idle";

  function clearDraft() {
    inputRef.current?.setText("");
    setDraft("");
  }

  function submit(value: string) {
    if (!value.trim() || busy) {
      return;
    }
    clearDraft();
    void send(value);
  }

  function onAction() {
    if (action === "stop") {
      void stop();
    } else if (action === "send") {
      submit(draft);
    } else if (action === "answer" && textPrompt) {
      clearDraft();
      void respond(textPrompt.messageId, textPrompt.interaction, { kind: "question_custom", answerText: text });
    } else if (action === "redirect") {
      clearDraft();
      void redirect(text).then((sent) => {
        if (!sent) {
          // Give the text back so it can be sent again.
          inputRef.current?.setText(text);
          setDraft(text);
        }
      });
    }
  }

  const placeholder = textPrompt
    ? "Type your answer"
    : formPrompt
      ? "Answer the request above"
      : unanswerable
        ? "Answer the question above"
        : permissionPending
          ? "Send a message to decline and redirect"
          : busy
            ? "Send a message to redirect"
            : agent && isNew
              ? `Message ${agent.name}`
              : "Message";

  // Header: the chat's title, then its project and agent.
  const chatProject = info?.projectDir ?? route.params.projectDir ?? (isNew ? projectDir : null);
  const chatAgentId = info?.agentId ?? null;
  const agentName = chatAgentId
    ? (agents.find((candidate) => candidate.id === chatAgentId)?.name ?? chatAgentId)
    : (route.params.agentName ?? (isNew ? (agent?.name ?? null) : null));
  const title = info?.title ?? (route.params.title?.trim() || "New chat");
  // Connection trouble shows in the banner below, so the subtitle always names project and agent.
  const subtitle = [projectLabel(chatProject, projects), agentName].filter(Boolean).join(" · ");

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader
        title={title}
        subtitle={subtitle || null}
        onBack={() => navigation.goBack()}
        trailing={
          chatProject && !isNew ? (
            <HeaderActions>
              <IconButton icon="folder" onPress={() => navigation.push("Project", { path: chatProject })} />
            </HeaderActions>
          ) : null
        }
      />
      <ConnectionBanner onOpenDetails={() => navigation.push("Connection")} />

      {isNew ? (
        <NewChatPanel
          agents={agents}
          agentId={agentId}
          onSelectAgent={setAgentId}
          askBeforeChanges={askBeforeChanges}
          onToggleAsk={() => setAskBeforeChanges((value) => !value)}
          projects={projects}
          projectDir={projectDir}
          onSelectProject={setProjectDir}
          onPick={submit}
        />
      ) : (
        <List
          dataSource={dataSource}
          renderers={renderers}
          anchorItem={anchorItem}
          contentPadding={{ top: space.sm, bottom: space.lg }}
          layout={{ flex: 1 }}
        />
      )}

      {error ? (
        <Text
          {...typography.subhead}
          color={colors.danger}
          layout={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}
        >
          {error}
        </Text>
      ) : null}

      {formPrompt?.interaction.elicitation ? (
        <ElicitationPanel
          key={formPrompt.interaction.toolCallId}
          elicitation={formPrompt.interaction.elicitation}
          onRespond={(response) => void respond(formPrompt.messageId, formPrompt.interaction, response)}
        />
      ) : null}

      <View
        layout={{
          paddingHorizontal: space.md,
          paddingTop: space.sm,
          paddingBottom: insets.bottom + keyboardInset + space.sm,
        }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            minHeight: size.composer,
            paddingLeft: space.lg,
            paddingRight: 7,
            gap: space.sm,
            borderWidth: 1,
          }}
          style={{ cornerRadius: radius.pill, background: colors.surface, borderColor: colors.border }}
        >
          <TextInput
            ref={inputRef}
            multiline
            defaultValue=""
            placeholder={placeholder}
            onTextChanged={(change) => setDraft(change.text)}
            layout={{ flex: 1, height: size.composer - 6 }}
          />
          <ComposerButton action={action} onPress={onAction} />
        </View>
      </View>
    </View>
  );
}

/** Send (blue arrow), stop (red square) or a dimmed arrow when there is nothing to send. */
function ComposerButton({
  action,
  onPress,
}: {
  action: "send" | "answer" | "redirect" | "stop" | "idle";
  onPress: () => void;
}) {
  const stopping = action === "stop";
  const active = action !== "idle";
  return (
    <Pressable
      onPress={onPress}
      disabled={!active}
      layout={{ width: size.iconButton, height: size.iconButton, justifyContent: "center", alignItems: "center" }}
      style={{
        cornerRadius: radius.pill,
        background: stopping ? colors.dangerSurface : active ? colors.accent : colors.surfaceRaised,
      }}
    >
      <Icon
        name={stopping ? "stop" : "arrowUp"}
        size={stopping ? size.icon.sm : size.icon.md}
        color={stopping ? colors.danger : active ? colors.accentText : colors.textFaint}
      />
    </Pressable>
  );
}

function NewChatPanel({
  agents,
  agentId,
  onSelectAgent,
  askBeforeChanges,
  onToggleAsk,
  projects,
  projectDir,
  onSelectProject,
  onPick,
}: {
  agents: Array<AgentSummary>;
  agentId: string;
  onSelectAgent: (id: string) => void;
  askBeforeChanges: boolean;
  onToggleAsk: () => void;
  projects: Array<Project>;
  projectDir: string | null;
  onSelectProject: (path: string | null) => void;
  onPick: (text: string) => void;
}) {
  const selected = agents.find((agent) => agent.id === agentId);
  const choices = projectChoices(projects, projectDir);
  return (
    <View
      layout={{
        flex: 1,
        justifyContent: "flex-end",
        paddingHorizontal: space.lg,
        paddingBottom: space.lg,
        gap: space.lg,
      }}
    >
      <View layout={{ gap: space.sm }}>
        <Text {...typography.footnote} fontWeight="medium" color={colors.textMuted}>
          Agent
        </Text>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
          {agents.map((agent) => {
            const active = agent.id === agentId;
            return (
              <Pressable
                key={agent.id}
                onPress={() => onSelectAgent(agent.id)}
                layout={{ paddingHorizontal: space.md, paddingVertical: space.sm, borderWidth: 1 }}
                style={{
                  cornerRadius: radius.pill,
                  background: active ? colors.accent : colors.surface,
                  borderColor: active ? colors.accent : colors.border,
                }}
              >
                <Text
                  {...typography.subhead}
                  fontWeight={active ? "semibold" : "regular"}
                  color={active ? colors.accentText : colors.text}
                >
                  {agent.name}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {selected?.description ? (
          <Text {...typography.footnote} color={colors.textFaint} numberOfLines={2}>
            {selected.description}
          </Text>
        ) : null}
      </View>

      {choices.length > 0 ? (
        <View layout={{ gap: space.sm }}>
          <Text {...typography.footnote} fontWeight="medium" color={colors.textMuted}>
            Project
          </Text>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
            <Pill label="None" active={projectDir === null} onPress={() => onSelectProject(null)} />
            {choices.map((project) => (
              <Pill
                key={project.key}
                label={project.name}
                active={projectDir !== null && projectKey(projectDir) === project.key}
                onPress={() => onSelectProject(project.path)}
              />
            ))}
          </View>
        </View>
      ) : null}

      {selected?.type !== "acp" ? (
        <Pressable
          onPress={onToggleAsk}
          layout={{ flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.xs }}
        >
          <View
            layout={{
              width: size.toggle.width,
              height: size.toggle.height,
              padding: (size.toggle.height - size.toggle.knob) / 2,
              alignItems: askBeforeChanges ? "flex-end" : "flex-start",
            }}
            style={{ cornerRadius: radius.pill, background: askBeforeChanges ? colors.accent : colors.surfaceRaised }}
          >
            <View
              layout={{ width: size.toggle.knob, height: size.toggle.knob }}
              style={{ cornerRadius: radius.pill, background: colors.text }}
            />
          </View>
          <View layout={{ flex: 1 }}>
            <Text {...typography.callout} color={colors.text}>
              Ask before changes
            </Text>
            <Text {...typography.footnote} color={colors.textFaint}>
              Approve each file edit and command from here
            </Text>
          </View>
        </Pressable>
      ) : null}

      <View layout={{ gap: space.sm }}>
        {SUGGESTIONS.map((suggestion) => (
          <Pressable
            key={suggestion}
            onPress={() => onPick(suggestion)}
            layout={{ paddingHorizontal: space.lg, paddingVertical: space.md }}
            style={{ cornerRadius: radius.md, background: colors.surface }}
          >
            <Text {...typography.callout} color={colors.textMuted}>
              {suggestion}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function OlderRow({ loading, onPress }: { loading: boolean; onPress: () => void }) {
  return (
    <View layout={{ paddingVertical: space.sm, alignItems: "center" }}>
      <Pressable
        onPress={onPress}
        disabled={loading}
        layout={{ paddingHorizontal: space.lg, paddingVertical: space.sm }}
        style={{ cornerRadius: radius.pill, background: colors.surface }}
      >
        <Text {...typography.subhead} color={colors.textMuted}>
          {loading ? "Loading…" : "Load earlier messages"}
        </Text>
      </Pressable>
    </View>
  );
}

const PROJECT_CHOICES = 6;

/** The first few active projects (pinned first), always including the selected one. */
function projectChoices(projects: Array<Project>, selectedPath: string | null): Array<Project> {
  const active = projects.filter((project) => !project.archived);
  const choices = active.slice(0, PROJECT_CHOICES);
  if (selectedPath) {
    const key = projectKey(selectedPath);
    const selected = projects.find((project) => project.key === key);
    if (!choices.some((project) => project.key === key)) {
      choices.push(
        selected ?? {
          path: selectedPath,
          key,
          name: baseName(selectedPath),
          customName: null,
          pinned: false,
          archived: false,
          chatCount: 0,
          lastUsedAt: 0,
        },
      );
    }
  }
  return choices;
}
