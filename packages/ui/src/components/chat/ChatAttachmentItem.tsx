import { useState } from "react";
import type { FC, KeyboardEvent } from "react";
import { Icon } from "@iconify/react";
import type { MessageFile } from "@argos/shared/types/agent-interface";
import { getMimeTypeIcon } from "#/lib/utils";
interface ChatAttachmentItemProps {
  file: MessageFile;
  removable?: boolean;
  onClick?: () => void;
  onRemove?: () => void;
}
const ChatAttachmentItem: FC<ChatAttachmentItemProps> = ({ file, removable = false, onClick, onRemove }) => {
  const mimeType = file.mimeType || "application/octet-stream";
  const thumbnail = file.thumbnail || "";
  const fileIcon = getMimeTypeIcon(mimeType);
  // Remember which thumbnail failed (not a boolean) so a new thumbnail URL
  // gets a fresh attempt without any reset effect.
  const [failedThumbnail, setFailedThumbnail] = useState<string | null>(null);
  const showThumbnail = thumbnail !== "" && thumbnail !== failedThumbnail;
  return (
    <div
      className="group inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border border-border/60 bg-muted/40 pr-1 pl-1 text-xs text-foreground transition-colors hover:bg-muted/70"
      {...(onClick
        ? {
            role: "button" as const,
            tabIndex: 0,
            onClick,
            onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClick();
              }
            },
          }
        : {})}
    >
      {showThumbnail ? (
        <img
          src={thumbnail}
          className="size-5 shrink-0 rounded object-cover"
          alt=""
          onError={() => setFailedThumbnail(thumbnail)}
        />
      ) : (
        <span className="flex size-5 shrink-0 items-center justify-center rounded bg-background/60">
          <Icon icon={fileIcon} className="size-3.5 text-muted-foreground" aria-hidden="true" />
        </span>
      )}
      <span className={`max-w-[180px] truncate ${removable ? "" : "pr-1.5"}`}>{file.name}</span>
      {removable && (
        <button
          type="button"
          className="flex size-5 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background/80 hover:text-foreground"
          aria-label={`Remove ${file.name}`}
          onClick={(e) => {
            e.stopPropagation();
            e.preventDefault();
            onRemove?.();
          }}
        >
          <Icon icon="lucide:x" className="size-3" />
        </button>
      )}
    </div>
  );
};
export default ChatAttachmentItem;
