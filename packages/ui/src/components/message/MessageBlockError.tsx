import { useState } from "react";
import type { FC } from "react";
import { Icon } from "@iconify/react";
import type { DisplayAssistantMessageBlock } from "#/components/chat/messageListItems";
import { openIssueReport } from "#/stores/ui/issueReport";

interface MessageBlockErrorProps {
  block: DisplayAssistantMessageBlock;
  messageId?: string;
  threadId?: string;
}

const STATUS_EXPLANATIONS: Record<string, string> = {
  "400": "Bad request (400)",
  "401": "Unauthorized (401)",
  "403": "Forbidden (403)",
  "404": "Not found (404)",
  "429": "Rate limited (429)",
  "500": "Server error (500)",
  "502": "Bad gateway (502)",
  "503": "Service unavailable (503)",
  "504": "Gateway timeout (504)",
};

/** Matches a whole status code, so "5000 tokens" is not read as a 500. */
function explainStatus(content: string): string {
  const match = /(?<![\w.])(40[0134]|429|50[0234])(?![\w.])/.exec(content);
  return match ? (STATUS_EXPLANATIONS[match[1] ?? ""] ?? "") : "";
}

export const MessageBlockError: FC<MessageBlockErrorProps> = ({ block, messageId, threadId }) => {
  const [isExpanded, setIsExpanded] = useState(false);

  const errorExplanation = explainStatus(block.content || "");

  if (block.status === "cancel") {
    return (
      <div className="text-muted-foreground text-sm flex flex-row gap-2 items-center py-2">
        <Icon icon="lucide:refresh-cw-off" />
        <span>{block.content || ""}</span>
      </div>
    );
  }

  return (
    <div className="cursor-default select-none">
      <button
        type="button"
        className="w-full text-xs text-red-500 flex flex-row items-center group text-left"
        onClick={() => setIsExpanded(!isExpanded)}
      >
        Request failed
        <Icon
          className={`hidden group-hover:block ml-2 transition-all${isExpanded ? " rotate-90" : ""}`}
          icon="lucide:chevron-right"
        />
      </button>
      {isExpanded && (
        <div className="text-xs max-w-full break-all whitespace-pre-wrap leading-7 text-red-400">
          {block.content || ""}
        </div>
      )}
      {errorExplanation && <div className="mt-2 text-red-400 font-medium">Cause of error: {errorExplanation}</div>}
      <button
        type="button"
        className="mt-2 inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 -ml-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        onClick={() => openIssueReport({ sessionId: threadId, messageId, errorText: block.content || undefined })}
      >
        <Icon icon="lucide:bug" className="size-3.5" />
        Report issue
      </button>
    </div>
  );
};
