import type { FC } from "react";
import type { DisplayAssistantMessageBlock } from "#/components/chat/messageListItems";

interface MessageBlockThinkProps {
  block: DisplayAssistantMessageBlock;
}

// Reasoning text only: collapsing and the duration header are owned by the
// surrounding turn fold (MessageTurnFold).
export const MessageBlockThink: FC<MessageBlockThinkProps> = ({ block }) => (
  <div className="overflow-hidden">
    <div className="min-h-0 overflow-hidden">
      <div className="text-xs leading-5 wrap-break-word whitespace-pre-wrap text-muted-foreground">
        {block.content?.trim() ?? ""}
      </div>
    </div>
  </div>
);
