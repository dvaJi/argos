import { useState } from "react";
import { Text } from "nitro-ui-renderer";
import type { ArgosClient } from "../lib/argos";
import { deleteChat, renameChat, setChatArchived, setChatPinned } from "../lib/sessionActions";
import { ActionSheet } from "./ActionSheet";
import type { SheetAction } from "./ActionSheet";
import { Field } from "./Field";
import { Button } from "./Pressable";
import { colors, typography } from "./theme";

export type ChatSummary = { id: string; title: string; pinned: boolean };

/**
 * Rename, pin, archive or delete a chat. Shows the menu, then the rename field or the delete
 * confirmation. `onDone` runs after a change lands (`deleted` when the chat is gone).
 */
export function ChatActionsSheet({
  client,
  chat,
  extraActions = [],
  onClose,
  onDone,
}: {
  client: ArgosClient;
  chat: ChatSummary;
  /** Actions shown first (an open chat adds undo, for example). */
  extraActions?: Array<SheetAction>;
  onClose: () => void;
  onDone: (change: "renamed" | "pinned" | "archived" | "deleted") => void;
}) {
  const [step, setStep] = useState<"menu" | "rename" | "delete">("menu");
  const [name, setName] = useState(chat.title);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = chat.title.trim() || "Untitled chat";

  async function run(change: "renamed" | "pinned" | "archived" | "deleted", task: () => Promise<void>) {
    setWorking(true);
    setError(null);
    try {
      await task();
      onDone(change);
      onClose();
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "That didn't work. Try again.");
      setWorking(false);
    }
  }

  const errorLine = error ? (
    <Text {...typography.subhead} color={colors.danger}>
      {error}
    </Text>
  ) : null;

  if (step === "rename") {
    return (
      <ActionSheet title="Rename chat" onClose={onClose}>
        <Field label="Name" defaultValue={chat.title} placeholder="Chat name" onChange={setName} />
        {errorLine}
        <Button
          label={working ? "Saving…" : "Save"}
          disabled={working || !name.trim() || name.trim() === chat.title.trim()}
          onPress={() => void run("renamed", () => renameChat(client, chat.id, name))}
        />
      </ActionSheet>
    );
  }

  if (step === "delete") {
    return (
      <ActionSheet
        title={`Delete "${title}"?`}
        message="The chat and its messages are removed from the server, also on your computer. This can't be undone."
        actions={[
          {
            label: working ? "Deleting…" : "Delete chat",
            destructive: true,
            disabled: working,
            onPress: () => void run("deleted", () => deleteChat(client, chat.id)),
          },
        ]}
        onClose={onClose}
      >
        {errorLine}
      </ActionSheet>
    );
  }

  return (
    <ActionSheet
      title={title}
      actions={[
        ...extraActions,
        { label: "Rename", onPress: () => setStep("rename") },
        {
          label: chat.pinned ? "Unpin" : "Pin to top",
          disabled: working,
          onPress: () => void run("pinned", () => setChatPinned(client, chat.id, !chat.pinned)),
        },
        {
          label: "Archive",
          detail: "Hides it from the list. It stays on the server.",
          disabled: working,
          onPress: () => void run("archived", () => setChatArchived(client, chat.id, true)),
        },
        { label: "Delete…", destructive: true, onPress: () => setStep("delete") },
      ]}
      onClose={onClose}
    >
      {errorLine}
    </ActionSheet>
  );
}
