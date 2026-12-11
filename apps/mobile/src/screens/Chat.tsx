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
import { AGENT_MODES, planCardState } from "../lib/agentMode";
import { DEFAULT_AGENT_ID } from "../lib/agents";
import type { AgentSummary } from "../lib/agents";
import { pendingInteractions } from "../lib/chatModel";
import { acpModelLabel, fetchAcpModelOption } from "../lib/models";
import type { AcpModelOption } from "../lib/models";
import type { ChatMessage } from "../lib/chatModel";
import { baseName, projectKey, projectLabel } from "../lib/projects";
import type { Project } from "../lib/projects";
import { useServer } from "../lib/server";
import { describeUndo, forkChat } from "../lib/sessionActions";
import { pickPhoto } from "../lib/device";
import type { PickedImage } from "../lib/device";
import { useArgosChat } from "../lib/useArgosChat";
import type { NewChatOptions, OutgoingFile } from "../lib/useArgosChat";
import { useChatExtras } from "../lib/useChatExtras";
import { ActionSheet } from "../ui/ActionSheet";
import type { SheetAction } from "../ui/ActionSheet";
import { ChatActionsSheet } from "../ui/ChatActionsSheet";
import { Notice, PlanCard, QueuePanel } from "../ui/ChatPanels";
import { ConnectionBanner } from "../ui/ConnectionBanner";
import { Field } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { ElicitationPanel } from "../ui/InteractionCard";
import { MessageRow } from "../ui/MessageRow";
import { Button, Pressable } from "../ui/Pressable";
import { HeaderActions, IconButton, Pill, ScreenHeader } from "../ui/ScreenHeader";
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
  | { kind: "mode" };

type ComposerAction = "send" | "answer" | "redirect" | "queue" | "stop" | "idle";

const REVISE_PLAN_PREFILL = "Revise the plan: ";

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
  // A model picked for this new chat (Model screen). ACP agents choose their own.
  const pickedModel = route.params.model ?? null;
  const argosPick = pickedModel?.providerId === "acp" ? null : pickedModel;
  const options = useMemo<NewChatOptions>(
    () => ({ agent, askBeforeChanges, projectDir, model: agent?.type === "acp" ? null : argosPick }),
    [agent, askBeforeChanges, projectDir, argosPick],
  );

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
  } = useArgosChat(client, route.params.sessionId, options);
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
  const [photos, setPhotos] = useState<Array<PickedImage>>([]);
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
  const action: ComposerAction = hasContent
    ? textPrompt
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

  function submit(value: string) {
    if ((!value.trim() && photos.length === 0) || busy) {
      return;
    }
    clearDraft();
    setPhotos([]);
    void send(value, photos.map(toOutgoingFile));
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
      submit(draft);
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

  // Model chip above the composer. Argos agents pick from the server's models; ACP agents
  // expose their own model option once their session runs.
  // A chat started on this screen uses the agent picked here; an opened one, its stored agent.
  const startedHere = route.params.sessionId === null;
  const chatAgentType =
    (startedHere ? agent?.type : agents.find((candidate) => candidate.id === chatAgentId)?.type) ?? "argos";
  // A new ACP chat reads its agent through the draft session the hook started for it.
  const chipsAreDraft = startedHere && sessionId === null && chatAgentType === "acp";
  const agentKnown = startedHere || info !== null;
  // Only ACP agents (Claude Code, Codex…) receive images; Argos agents get the text alone.
  const canAttach = agentKnown && chatAgentType === "acp" && !busy;
  const [acpModelFor, setAcpModel] = useState<{ sessionId: string; option: AcpModelOption | null } | null>(null);
  const acpModel = acpModelFor?.sessionId === chatSessionId ? acpModelFor.option : null;
  useEffect(() => {
    // Read between turns: the agent session may only exist once the first turn ran, or already
    // run as a draft session for a new chat (no sessionId yet).
    if (!chatSessionId || chatAgentType !== "acp" || busy) {
      return;
    }
    let cancelled = false;
    fetchAcpModelOption(client, chatSessionId)
      .then((option) => {
        if (!cancelled) {
          setAcpModel({ sessionId: chatSessionId, option });
        }
      })
      .catch((error_: unknown) => console.warn("[chat] fetchAcpModelOption failed", error_));
    return () => {
      cancelled = true;
    };
  }, [client, chatSessionId, chatAgentType, busy]);
  // A pick made on the Model screen wins until the next read.
  const extras = useChatExtras(client, chatSessionId, agentKnown ? chatAgentType : null, busy);
  const planState = planCardState(extras.plan, extras.mode, busy);
  const modeChip =
    chatAgentType === "acp"
      ? extras.acpMode
        ? acpModelLabel(extras.acpMode)
        : null
      : sessionId && extras.mode
        ? (AGENT_MODES.find((entry) => entry.value === extras.mode)?.label ?? null)
        : null;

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

  const modeActions = (): Array<SheetAction> =>
    chatAgentType === "acp"
      ? (extras.acpMode?.choices ?? []).map((choice) => ({
          label: choice.label,
          detail: choice.description,
          selected: choice.value === extras.acpMode?.current,
          onPress: () => void runAction(() => extras.changeAcpMode(choice.value), "Couldn't change the mode."),
        }))
      : AGENT_MODES.map((entry) => ({
          label: entry.label,
          detail: entry.description,
          selected: entry.value === extras.mode,
          onPress: () => void runAction(() => extras.changeMode(entry.value), "Couldn't change the mode."),
        }));

  const acpPick =
    pickedModel?.providerId === "acp" && route.params.acpModelSessionId === chatSessionId ? pickedModel : null;
  const argosModel = argosPick ?? info?.model ?? (isNew ? (agent?.defaultModel ?? null) : null);
  const modelChip = !agentKnown
    ? null
    : chatAgentType === "acp"
      ? acpModel && chatSessionId
        ? {
            label: acpPick?.name ?? acpModelLabel(acpModel),
            current: { providerId: "acp", modelId: acpPick?.modelId ?? acpModel.current },
          }
        : null
      : { label: argosPick?.name ?? argosModel?.modelId ?? "Default model", current: argosModel };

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
        {photos.length > 0 ? (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm, paddingBottom: space.sm }}>
            {photos.map((photo, index) => (
              <PhotoChip
                key={`${photo.name}-${index}`}
                photo={photo}
                onRemove={() => setPhotos((current) => current.filter((_, at) => at !== index))}
              />
            ))}
          </View>
        ) : null}
        {modelChip || modeChip ? (
          <View layout={{ flexDirection: "row", alignItems: "center", paddingBottom: space.sm }}>
            {modelChip ? (
              <ComposerChip
                label={modelChip.label}
                onPress={() =>
                  navigation.push("Model", {
                    sessionId: chatSessionId,
                    draft: chipsAreDraft,
                    agentType: chatAgentType,
                    current: modelChip.current,
                  })
                }
              />
            ) : null}
            {modeChip ? <ComposerChip label={modeChip} onPress={() => setSheet({ kind: "mode" })} /> : null}
          </View>
        ) : null}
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
          {canAttach ? (
            <Pressable
              onPress={attachPhoto}
              disabled={photos.length >= MAX_PHOTOS}
              layout={{
                width: size.iconButton - 8,
                height: size.iconButton,
                alignItems: "center",
                justifyContent: "center",
                marginLeft: -space.sm,
              }}
            >
              <Icon name="image" size={size.icon.md} color={colors.textMuted} />
            </Pressable>
          ) : null}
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
          message={chatAgentType === "acp" ? "The agent's own modes." : "How much the agent does without asking."}
          actions={modeActions()}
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

function toOutgoingFile(photo: PickedImage): OutgoingFile {
  return {
    name: photo.name,
    // No server path: the image travels inline as a data: URL, like the desktop's pasted images.
    path: "",
    mimeType: photo.mimeType,
    size: Math.round((photo.base64.length * 3) / 4),
    content: `data:${photo.mimeType};base64,${photo.base64}`,
  };
}

function PhotoChip({ photo, onRemove }: { photo: PickedImage; onRemove: () => void }) {
  return (
    <View
      layout={{ flexDirection: "row", alignItems: "center", gap: space.xs, paddingLeft: space.md, borderWidth: 1 }}
      style={{ cornerRadius: radius.pill, background: colors.surface, borderColor: colors.border }}
    >
      <Icon name="image" size={size.icon.xs} color={colors.textMuted} />
      <Text {...typography.footnote} color={colors.textMuted}>
        {`Photo · ${photo.width}×${photo.height}`}
      </Text>
      <Pressable
        onPress={onRemove}
        layout={{
          width: size.iconButton - 8,
          height: size.iconButton - 8,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon name="close" size={size.icon.xs} color={colors.textMuted} />
      </Pressable>
    </View>
  );
}

function ComposerChip({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      layout={{ flexDirection: "row", alignItems: "center", flexShrink: 1, gap: space.xs, paddingHorizontal: space.md }}
    >
      <Text {...typography.footnote} color={colors.textMuted} numberOfLines={1} layout={{ flexShrink: 1 }}>
        {label}
      </Text>
      <Icon name="chevronDown" size={size.icon.xs} color={colors.textMuted} />
    </Pressable>
  );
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

/** Send (blue arrow), stop (red square) or a dimmed arrow when there is nothing to send. */
function ComposerButton({ action, onPress }: { action: ComposerAction; onPress: () => void }) {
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
