import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { ListDataSource, List, Text, View, useKeyboardInset, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers, TextInputRef } from "nitro-ui-renderer";
import { AGENT_MODES, planCardState } from "../lib/agentMode";
import { pendingInteractions } from "../lib/chatModel";
import { acpOptionKind, acpOptionValue } from "../lib/models";
import type { AcpOption, AcpOptionKind } from "../lib/models";
import type { ChatMessage } from "../lib/chatModel";
import { projectLabel } from "../lib/projects";
import { effortLabel, EFFORTS } from "../lib/reasoning";
import { useServer } from "../lib/server";
import { describeUndo, forkChat } from "../lib/sessionActions";
import { copyText, haptic, pickPhoto } from "../lib/device";
import type { Photo } from "../lib/device";
import { useArgosChat } from "../lib/useArgosChat";
import type { OutgoingFile } from "../lib/useArgosChat";
import { useChatExtras } from "../lib/useChatExtras";
import { useAcpOptions, useEffort } from "../lib/useComposerOptions";
import { useNewChat } from "../lib/useNewChat";
import { CURRENT_CHECKOUT } from "../lib/worktrees";
import { ActionSheet } from "../ui/ActionSheet";
import type { SheetAction } from "../ui/ActionSheet";
import { ChatActionsSheet } from "../ui/ChatActionsSheet";
import { Notice, PlanCard, QueuePanel } from "../ui/ChatPanels";
import { Composer, ComposerChip } from "../ui/Composer";
import type { ComposerAction } from "../ui/Composer";
import { ConnectionBanner } from "../ui/ConnectionBanner";
import { Field } from "../ui/Field";
import { Icon } from "../ui/Icon";
import type { IconName } from "../ui/Icon";
import { ElicitationPanel } from "../ui/InteractionCard";
import { MessageRow } from "../ui/MessageRow";
import { NewChatPanel } from "../ui/NewChatPanel";
import { ProjectSheet, WorkspaceSheet } from "../ui/NewChatSheets";
import { Button, Pressable } from "../ui/Pressable";
import { HeaderActions, IconButton, ScreenHeader } from "../ui/ScreenHeader";
import { colors, radius, size, space, typography } from "../ui/theme";
import type { Routes, ScreenNavigation } from "./routes";

type Rows = {
  message: { message: ChatMessage; expanded: ReadonlyArray<string> };
  older: { loading: boolean };
};
const NONE_OPEN: ReadonlyArray<string> = [];
const OLDER_KEY = "load-older";

/** What the bottom sheet shows, if anything. */
type Sheet =
  | { kind: "chat" }
  | { kind: "message"; message: ChatMessage }
  | { kind: "edit"; message: ChatMessage }
  | { kind: "agent" | "project" | "workspace" | "effort" | "mode" }
  | { kind: "option"; optionId: string };

const ACP_OPTION_ICONS: Record<AcpOptionKind, IconName> = {
  model: "box",
  reasoning: "gauge",
  mode: "shield",
  collaboration: "bot",
  other: "sliders",
};

/** The list anchors again only when the anchor changes, so each jump to the end alternates between these. */
const LATEST_ALIGNMENTS = [1, 0.9999];
/** Scrolling up further than this offers the way back down. */
const SCROLLED_UP_POINTS = 400;

const REVISE_PLAN_PREFILL = "Revise the plan: ";

export function ChatScreen() {
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const navigation = useNavigation<ScreenNavigation<"Chat">>();
  const route = useRoute<{ key: string; name: "Chat"; params: Routes["Chat"] }>();
  const { client, agents, projects } = useServer();

  // A model picked for this new chat, or the one an open chat just switched to (Model screen).
  // ACP agents have their own models, so theirs never count as an Argos pick.
  const pickedModel = route.params.model ?? null;
  const argosPick = pickedModel?.providerId === "acp" ? null : pickedModel;
  // New-chat choices; fixed once the first message creates the session.
  const startedHere = route.params.sessionId === null;
  const newChat = useNewChat(client, {
    active: startedHere,
    agents,
    projects,
    initialProjectDir: route.params.projectDir ?? null,
    pickedModel: argosPick,
  });
  const { agent, projectDir } = newChat;

  const {
    sessionId,
    chatSessionId,
    info,
    messages,
    error,
    busy,
    sending,
    send,
    redirect,
    rerun,
    restore,
    stop,
    respond,
    hasOlder,
    loadingOlder,
    loadOlder,
  } = useArgosChat(client, route.params.sessionId, newChat.options, newChat.setWorkspace);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [notice, setNotice] = useState<{ text: string; redoId: string | null } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Prompts answered outside the list: a typed answer goes through the composer, a form docks above it.
  const pending = pendingInteractions(messages);
  const textPrompt = pending.findLast((entry) => entry.interaction.allowCustom) ?? null;
  const formPrompt = pending.find((entry) => entry.interaction.elicitation) ?? null;
  const permissionPending = pending.some((entry) => entry.interaction.kind === "permission");
  // A question or request the composer can't answer (options only, or an unreadable form): steering
  // past it would leave the agent blocked, so the composer waits, like the desktop.
  const unanswerable = pending.some((entry) => entry.interaction.kind !== "permission") && !textPrompt && !formPrompt;
  const [draft, setDraft] = useState("");
  /** Photos waiting to go with the next message (ACP agents only). */
  const [photos, setPhotos] = useState<Array<Photo>>([]);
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
      new ListDataSource<Rows>({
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
  const [jumps, setJumps] = useState(0);
  const [heldAnchor, setHeldAnchor] = useState<{ key: string; whileLast: string | undefined } | null>(null);
  const anchorItem =
    heldAnchor && heldAnchor.whileLast === last?.id
      ? { type: "message" as const, key: heldAnchor.key, alignment: 0 }
      : last
        ? { type: "message" as const, key: last.id, alignment: LATEST_ALIGNMENTS[jumps % 2] }
        : undefined;

  // The list only reports its offset: the furthest one seen stands for the end of the chat.
  const furthest = useRef(0);
  const [scrolledUp, setScrolledUp] = useState(false);
  function trackScroll(offset: number) {
    furthest.current = Math.max(furthest.current, offset);
    setScrolledUp(furthest.current - offset > SCROLLED_UP_POINTS);
  }
  function jumpToLatest() {
    furthest.current = 0;
    setScrolledUp(false);
    setHeldAnchor(null);
    setJumps((count) => count + 1);
  }

  const showOlder = useCallback(async () => {
    const lastId = last?.id;
    const previousFirst = await loadOlder();
    if (previousFirst) {
      setHeldAnchor({ key: previousFirst, whileLast: lastId });
    }
  }, [last?.id, loadOlder]);

  // The chat's project: scopes the Workspace sections and the header shortcut.
  const chatProject = info?.projectDir ?? route.params.projectDir ?? (isNew ? projectDir : null);

  // Retry, edit and fork work on stored messages, between turns.
  const canAct = sessionId !== null && !busy;
  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      message: ({ item }) => (
        <MessageRow
          message={item.data.message}
          expanded={item.data.expanded}
          onToggleGroup={(index) => toggleGroup(item.data.message.id, index)}
          onRespond={(interaction, response) => void respond(item.data.message.id, interaction, response)}
          onOpenArtifact={(artifact) =>
            navigation.push("Workspace", {
              sessionId,
              root: chatProject,
              section: "artifacts",
              artifactId: artifact.identifier || null,
              initialArtifact: artifact,
            })
          }
          onActions={
            canAct && isStored(item.data.message)
              ? () => setSheet({ kind: "message", message: item.data.message })
              : undefined
          }
        />
      ),
      older: ({ item }) => <OlderRow loading={item.data.loading} onPress={() => void showOlder()} />,
    }),
    [respond, showOlder, toggleGroup, canAct, navigation, sessionId, chatProject],
  );

  const text = draft.trim();
  /** What the round button does now. */
  // While a turn runs a message queues for after it, like on the desktop; with a permission
  // prompt open it declines the prompt and redirects the agent instead.
  const hasContent = text !== "" || (photos.length > 0 && !busy);
  // An ACP agent can't run without a folder (the panel says so).
  const needsProject = isNew && agent?.type === "acp" && !projectDir;
  const action: ComposerAction = hasContent
    ? needsProject
      ? "idle"
      : textPrompt
        ? "answer"
        : formPrompt || unanswerable
          ? "idle"
          : busy
            ? sessionId && !sending
              ? permissionPending
                ? "redirect"
                : "queue"
              : "idle"
            : "send"
    : busy
      ? "stop"
      : "idle";

  function setComposerText(value: string) {
    inputRef.current?.setText(value);
    setDraft(value);
  }

  function clearDraft() {
    inputRef.current?.setText("");
    setDraft("");
  }

  async function submit() {
    if ((!draft.trim() && photos.length === 0) || busy) {
      return;
    }
    const unsent = { text: draft, photos };
    clearDraft();
    setPhotos([]);
    if (!(await send(unsent.text, unsent.photos.map(toOutgoingFile), effort.picked))) {
      setComposerText(unsent.text);
      setPhotos(unsent.photos);
    }
  }

  function attachPhoto() {
    pickPhoto()
      .then((photo) => {
        if (photo) {
          setPhotos((current) => [...current, photo].slice(-MAX_PHOTOS));
        }
      })
      .catch((error_: unknown) => setActionError(error_ instanceof Error ? error_.message : "Couldn't add the photo."));
  }

  function onAction() {
    if (action === "stop") {
      void stop();
    } else if (action === "send") {
      void submit();
    } else if (action === "answer" && textPrompt) {
      clearDraft();
      void respond(textPrompt.messageId, textPrompt.interaction, { kind: "question_custom", answerText: text });
    } else if (action === "queue") {
      clearDraft();
      extras.queueText(text).catch((error_: unknown) => {
        setActionError(error_ instanceof Error ? error_.message : "Couldn't queue that message.");
        setComposerText(text);
      });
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
            ? "Queue a message for after this turn"
            : agent && isNew
              ? `Message ${agent.name}`
              : "Message";

  // Header: the chat's title, then its project and agent.
  const chatAgentId = info?.agentId ?? null;
  const agentName = chatAgentId
    ? (agents.find((candidate) => candidate.id === chatAgentId)?.name ?? chatAgentId)
    : (route.params.agentName ?? (isNew ? (agent?.name ?? null) : null));
  const title = info?.title ?? (route.params.title?.trim() || "New chat");
  // Connection trouble shows in the banner below, so the subtitle always names project and agent.
  const subtitle = [projectLabel(chatProject, projects), agentName].filter(Boolean).join(" · ");

  // A chat started on this screen uses the agent picked here; an opened one, its stored agent.
  const chatAgentType =
    (startedHere ? agent?.type : agents.find((candidate) => candidate.id === chatAgentId)?.type) ?? "argos";
  const agentKnown = startedHere || info !== null;
  // Only ACP agents (Claude Code, Codex…) receive images; Argos agents get the text alone.
  const canAttach = agentKnown && chatAgentType === "acp" && !busy;
  const isAcp = agentKnown && chatAgentType === "acp";
  // Read again after the Model screen switched the agent's model.
  const acp = useAcpOptions(client, isAcp ? chatSessionId : null, busy, pickedModel);
  const argosModel =
    !agentKnown || isAcp ? null : (argosPick ?? info?.model ?? (startedHere ? newChat.options.model : null));
  const effort = useEffort(client, sessionId, argosModel);
  const extras = useChatExtras(client, chatSessionId, agentKnown ? chatAgentType : null, busy);
  const planState = planCardState(extras.plan, extras.mode, busy);
  const mode =
    isAcp || !agentKnown ? null : sessionId ? (extras.mode ?? (startedHere ? newChat.mode : null)) : newChat.mode;

  async function runAction(task: () => Promise<void>, failure: string) {
    setSheet(null);
    setActionError(null);
    try {
      await task();
    } catch (error_) {
      setActionError(error_ instanceof Error ? error_.message : failure);
    }
  }

  async function undoLastTurn() {
    const result = await extras.undoLastTurn();
    if (!result) {
      return;
    }
    setComposerText(result.inputText);
    setNotice({ text: `Turn undone. ${describeUndo(result)}`.trim(), redoId: result.userMessageId });
    await restore();
  }

  async function redo(userMessageId: string) {
    setNotice(null);
    await extras.redo(userMessageId);
    setComposerText("");
    await restore();
  }

  async function fork(message: ChatMessage) {
    if (!sessionId) {
      return;
    }
    const forkId = await forkChat(client, sessionId, message.id);
    navigation.push("Chat", { sessionId: forkId, projectDir: chatProject });
  }

  const messageActions = (message: ChatMessage): Array<SheetAction> => [
    ...(message.text.trim()
      ? [
          {
            label: "Copy text",
            onPress: () => {
              setSheet(null);
              // Android shows what was copied itself.
              copyText(message.text);
              haptic("select");
            },
          },
        ]
      : []),
    ...(message.role === "user"
      ? [{ label: "Edit and resend", onPress: () => setSheet({ kind: "edit", message }) }]
      : []),
    {
      label: "Retry",
      detail:
        message.role === "user"
          ? "Send this message again. Later messages are removed."
          : "Ask again for a new answer. This answer and later messages are removed.",
      onPress: () =>
        void runAction(async () => {
          await rerun(message.id);
        }, "Couldn't retry."),
    },
    {
      label: "Fork from here",
      detail: "A new chat with the messages up to this one.",
      onPress: () => void runAction(() => fork(message), "Couldn't fork the chat."),
    },
  ];

  const sheetOption = sheet?.kind === "option" ? acp.options.find((option) => option.id === sheet.optionId) : undefined;

  function openModels(current: { providerId: string; modelId: string } | null) {
    navigation.push("Model", {
      sessionId: isAcp ? chatSessionId : sessionId,
      // A new ACP chat reads its agent through the draft session the hook started for it.
      draft: isAcp && sessionId === null,
      agentType: chatAgentType,
      current,
    });
  }

  function onAcpChip(option: AcpOption) {
    if (option.type === "boolean") {
      void runAction(() => acp.change(option.id, option.currentValue !== true), `Couldn't change ${option.label}.`);
    } else if (acpOptionKind(option) === "model") {
      openModels({ providerId: "acp", modelId: String(option.currentValue) });
    } else {
      setSheet({ kind: "option", optionId: option.id });
    }
  }

  const modelLabel =
    argosPick?.name ??
    (argosModel
      ? (effort.modelName ?? (sessionId ? argosModel.modelId : newChat.defaultModel?.name) ?? argosModel.modelId)
      : startedHere
        ? newChat.noModel
          ? "No model"
          : "Loading model…"
        : "Choose a model");

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader
        title={title}
        subtitle={subtitle || null}
        onBack={() => navigation.goBack()}
        trailing={
          sessionId ? (
            <HeaderActions>
              {chatProject ? (
                <IconButton icon="folder" onPress={() => navigation.push("Project", { path: chatProject })} />
              ) : null}
              <IconButton icon="more" onPress={() => setSheet({ kind: "chat" })} />
            </HeaderActions>
          ) : null
        }
      />
      <ConnectionBanner onOpenDetails={() => navigation.push("Connection")} />

      {isNew ? (
        <NewChatPanel
          agent={agent}
          projectName={projectDir ? projectLabel(projectDir, projects) : null}
          workspace={newChat.workspace}
          showWorkspace={newChat.git !== null}
          onPickAgent={() => setSheet({ kind: "agent" })}
          onPickProject={() => setSheet({ kind: "project" })}
          onPickWorkspace={() => setSheet({ kind: "workspace" })}
          compact={keyboardInset > 0 || draft !== ""}
          onSuggest={(prompt) => {
            setComposerText(prompt);
            inputRef.current?.focus();
          }}
        />
      ) : (
        <View layout={{ flex: 1 }}>
          <List
            dataSource={dataSource}
            renderers={renderers}
            anchorItem={anchorItem}
            onScroll={(event) => trackScroll(event.contentOffset.y)}
            contentPadding={{ top: space.sm, bottom: space.lg }}
            layout={{ flex: 1 }}
          />
          {scrolledUp ? <JumpToLatest onPress={jumpToLatest} /> : null}
        </View>
      )}

      {error || actionError ? (
        <Text
          {...typography.subhead}
          color={colors.danger}
          layout={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}
        >
          {actionError ?? error ?? ""}
        </Text>
      ) : null}

      {notice ? (
        <Notice
          text={notice.text}
          actionLabel={notice.redoId ? "Redo" : undefined}
          onAction={() => {
            const redoId = notice.redoId;
            if (redoId) {
              void runAction(() => redo(redoId), "Couldn't redo the turn.");
            }
          }}
          onDismiss={() => setNotice(null)}
        />
      ) : null}
      {extras.plan && planState ? (
        <PlanCard
          key={extras.plan.revision}
          plan={extras.plan}
          state={planState}
          onApprove={extras.approve}
          onRevise={() => {
            setComposerText(REVISE_PLAN_PREFILL);
            inputRef.current?.focus();
          }}
        />
      ) : null}
      <QueuePanel
        items={extras.queue}
        onSendNow={(itemId) => void runAction(() => extras.sendQueuedNow(itemId), "Couldn't send it now.")}
        onRemove={(itemId) => void runAction(() => extras.removeQueuedItem(itemId), "Couldn't remove it.")}
      />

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
        <Composer
          inputRef={inputRef}
          placeholder={placeholder}
          onChangeText={setDraft}
          photos={photos}
          onRemovePhoto={(id) => setPhotos((current) => current.filter((photo) => photo.id !== id))}
          onAttach={canAttach && photos.length < MAX_PHOTOS ? attachPhoto : null}
          action={action}
          onAction={onAction}
        >
          {isAcp
            ? acp.options.map((option) => (
                <ComposerChip
                  key={option.id}
                  icon={ACP_OPTION_ICONS[acpOptionKind(option)]}
                  label={acpOptionValue(option)}
                  opens={option.type === "select"}
                  onPress={() => onAcpChip(option)}
                />
              ))
            : null}
          {agentKnown && !isAcp ? (
            <ComposerChip icon="box" label={modelLabel} onPress={() => openModels(argosModel)} />
          ) : null}
          {effort.active ? (
            <ComposerChip
              icon="gauge"
              label={effortLabel(effort.active)}
              onPress={() => setSheet({ kind: "effort" })}
            />
          ) : null}
          {mode ? (
            <ComposerChip
              icon="shield"
              label={AGENT_MODES.find((entry) => entry.value === mode)?.label ?? mode}
              onPress={() => setSheet({ kind: "mode" })}
            />
          ) : null}
        </Composer>
      </View>

      {sheet?.kind === "chat" && sessionId ? (
        <ChatActionsSheet
          client={client}
          chat={{ id: sessionId, title, pinned: info?.pinned ?? false }}
          extraActions={
            extras.canUndo && !busy
              ? [
                  {
                    label: "Undo last turn",
                    detail: "Reverts the files it changed and puts your message back in the composer.",
                    onPress: () => void runAction(undoLastTurn, "Couldn't undo the turn."),
                  },
                ]
              : []
          }
          onClose={() => setSheet(null)}
          onDone={(change) => (change === "deleted" || change === "archived" ? navigation.goBack() : void restore())}
        />
      ) : null}
      {sheet?.kind === "message" ? (
        <ActionSheet
          title={sheet.message.role === "user" ? "Your message" : "Answer"}
          message={sheet.message.text.slice(0, 140) || null}
          actions={messageActions(sheet.message)}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet?.kind === "edit" ? (
        <EditMessageSheet
          message={sheet.message}
          onClose={() => setSheet(null)}
          onSend={(value) =>
            void runAction(async () => {
              await rerun(sheet.message.id, value);
            }, "Couldn't resend the message.")
          }
        />
      ) : null}
      {sheet?.kind === "mode" ? (
        <ActionSheet
          title="Mode"
          message="How much the agent does without asking."
          actions={AGENT_MODES.map((entry) => ({
            label: entry.label,
            detail: entry.description,
            selected: entry.value === mode,
            onPress: () => {
              if (sessionId) {
                void runAction(() => extras.changeMode(entry.value), "Couldn't change the mode.");
              } else {
                newChat.setMode(entry.value);
                setSheet(null);
              }
            },
          }))}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet?.kind === "effort" && effort.levels ? (
        <ActionSheet
          title="Reasoning effort"
          actions={EFFORTS.filter(({ value }) => effort.levels?.levels.includes(value)).map(
            ({ value, label, detail }) => ({
              label: value === effort.levels?.defaultLevel ? `${label} (default)` : label,
              detail,
              selected: value === effort.active,
              onPress: () => void runAction(() => effort.change(value), "Couldn't change the effort."),
            }),
          )}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheetOption ? (
        <ActionSheet
          title={sheetOption.label}
          actions={(sheetOption.options ?? []).map((choice) => ({
            key: choice.value,
            label: choice.label || choice.value,
            detail: choice.description,
            selected: choice.value === sheetOption.currentValue,
            onPress: () =>
              void runAction(() => acp.change(sheetOption.id, choice.value), `Couldn't change ${sheetOption.label}.`),
          }))}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet?.kind === "agent" ? (
        <ActionSheet
          title="Agent"
          actions={agents.map((entry) => ({
            key: entry.id,
            label: entry.name,
            detail: entry.description,
            selected: entry.id === newChat.agentId,
            onPress: () => {
              newChat.setAgentId(entry.id);
              // Only ACP agents take photos.
              setPhotos([]);
              setSheet(null);
            },
          }))}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet?.kind === "project" ? (
        <ProjectSheet
          projects={projects}
          projectDir={projectDir}
          required={agent?.type === "acp"}
          onPick={(path) => {
            newChat.setProjectDir(path);
            setSheet(null);
          }}
          onAdd={() => {
            setSheet(null);
            navigation.push("AddProject");
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet?.kind === "workspace" && newChat.git ? (
        <WorkspaceSheet
          git={newChat.git}
          workspace={newChat.workspace ?? CURRENT_CHECKOUT}
          onPick={(workspace) => {
            newChat.setWorkspace(workspace);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </View>
  );
}

/** Ids the server knows: optimistic rows ("local-…") can't be retried or forked yet. */
function isStored(message: ChatMessage): boolean {
  return !message.id.startsWith("local-") && message.createdAt !== null;
}

/** At most this many photos per message: each is about 200–400 KB once encoded. */
const MAX_PHOTOS = 4;

function toOutgoingFile(photo: Photo): OutgoingFile {
  return {
    name: photo.name,
    // No server path: the image travels inline as a data: URL, like the desktop's pasted images.
    path: "",
    mimeType: photo.mimeType,
    size: Math.round((photo.base64.length * 3) / 4),
    content: `data:${photo.mimeType};base64,${photo.base64}`,
  };
}

function EditMessageSheet({
  message,
  onClose,
  onSend,
}: {
  message: ChatMessage;
  onClose: () => void;
  onSend: (text: string) => void;
}) {
  const [value, setValue] = useState(message.text);
  return (
    <ActionSheet title="Edit and resend" message="Later messages are replaced by the new answer." onClose={onClose}>
      <Field label="Message" defaultValue={message.text} onChange={setValue} />
      <Button label="Send" disabled={!value.trim()} onPress={() => onSend(value)} />
    </ActionSheet>
  );
}

/** Floats over the end of the list while an older part of the chat is on screen. */
function JumpToLatest({ onPress }: { onPress: () => void }) {
  return (
    <View layout={{ position: "absolute", left: 0, right: 0, bottom: space.md, alignItems: "center" }}>
      <Pressable
        onPress={onPress}
        layout={{
          height: size.iconButton,
          paddingHorizontal: space.lg,
          flexDirection: "row",
          alignItems: "center",
          gap: space.xs,
          borderWidth: 1,
        }}
        style={{ cornerRadius: radius.pill, background: colors.surfaceRaised, borderColor: colors.border }}
      >
        <Icon name="chevronDown" size={size.icon.sm} color={colors.text} />
        <Text {...typography.subhead} fontWeight="medium" color={colors.text}>
          Latest
        </Text>
      </Pressable>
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
