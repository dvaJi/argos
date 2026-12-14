import { useEffect, useState } from "react";
import { countAgentChats } from "../lib/settings/agents";
import type { AgentChats, ChatsPlan } from "../lib/settings/agents";
import { count, errorText } from "../lib/settings/shared";
import { useServer } from "../lib/server";
import { ActionSheet } from "./ActionSheet";
import type { SheetAction } from "./ActionSheet";

/** Confirms removing an agent. An agent with chats needs a decision about them first. */
export function RemoveAgentSheet({
  agent,
  verb,
  onRemove,
  onClose,
}: {
  agent: { id: string; name: string };
  verb: "Delete" | "Uninstall" | "Remove";
  onRemove: (plan: ChatsPlan) => void;
  onClose: () => void;
}) {
  const { client, agents } = useServer();
  const [chats, setChats] = useState<AgentChats | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    countAgentChats(client, agent.id)
      .then(setChats)
      .catch((error: unknown) => setFailure(errorText(error, "Couldn't check the agent's chats.")));
  }, [client, agent.id]);

  let message = "Checking its chats…";
  let actions: Array<SheetAction> = [];
  if (failure) {
    // Without knowing about the chats, removing the agent could strand them.
    message = `${failure} Nothing was changed.`;
  } else if (chats && chats.used === 0) {
    message = "It has no chats.";
    // Unsent drafts still count as chats on the server.
    const plan: ChatsPlan = chats.total > 0 ? { kind: "delete" } : { kind: "none" };
    actions = [{ label: verb, destructive: true, onPress: () => onRemove(plan) }];
  } else if (chats) {
    message = `It has ${count(chats.used, "chat")}. Running ones are stopped first. What should happen to them?`;
    actions = [
      ...agents
        .filter((other) => other.type === "argos" && other.id !== agent.id)
        .map((other) => ({
          key: other.id,
          label: `Move them to ${other.name}`,
          onPress: () => onRemove({ kind: "move", toAgentId: other.id }),
        })),
      {
        label: `Delete ${chats.used === 1 ? "the chat" : `all ${chats.used} chats`}`,
        detail: "This can't be undone.",
        destructive: true,
        onPress: () => onRemove({ kind: "delete" }),
      },
    ];
  }

  return <ActionSheet title={`${verb} ${agent.name}?`} message={message} actions={actions} onClose={onClose} />;
}
