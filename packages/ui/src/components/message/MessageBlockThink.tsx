import { type FC, useState, useEffect } from "react";
import { createConfigClient } from "#api/ConfigClient";
import type { DisplayAssistantMessageBlock } from "#/components/chat/messageListItems";
interface MessageBlockThinkProps {
  block: DisplayAssistantMessageBlock;
  usage: {
    reasoning_start_time: number;
    reasoning_end_time: number;
  };
  onToggleCollapse?: (isCollapsed: boolean) => void;
}
type ReasoningTimeRange = {
  start: number;
  end: number;
};
const toReasoningTimeRange = (value: DisplayAssistantMessageBlock["reasoning_time"]): ReasoningTimeRange | null => {
  if (!value || typeof value !== "object") return null;
  return typeof value.start === "number" && typeof value.end === "number"
    ? {
        start: value.start,
        end: value.end,
      }
    : null;
};

// Shared config client + a single cached read of the "think_collapse" setting.
// Every mounted think block previously issued its own bridge roundtrip on mount;
// the setting only ever changes through this component's toggle, so a
// module-level write-through cache is safe.
type ConfigClient = ReturnType<typeof createConfigClient>;
let sharedConfigClient: ConfigClient | null = null;
const getConfigClient = () => (sharedConfigClient ??= createConfigClient());
let thinkCollapseCache: boolean | null = null;
let thinkCollapseRequest: Promise<boolean> | null = null;
function getThinkCollapseSetting(): Promise<boolean> {
  if (thinkCollapseCache !== null) return Promise.resolve(thinkCollapseCache);
  thinkCollapseRequest ??= getConfigClient()
    .getSetting("think_collapse")
    .then((val) => {
      // Only apply the fetched value while the cache is still empty so a newer
      // toggle write-through cannot be overwritten by a stale in-flight read.
      if (thinkCollapseCache === null) {
        thinkCollapseCache = Boolean(val);
      }
      return thinkCollapseCache;
    })
    .catch((err: unknown) => {
      thinkCollapseRequest = null; // allow retry on next mount
      throw err;
    });
  return thinkCollapseRequest;
}
function setThinkCollapseSetting(value: boolean): Promise<unknown> {
  thinkCollapseCache = value; // write-through: later mounts see the new value immediately
  return getConfigClient().setSetting("think_collapse", value);
}

const MessageBlockThinkBase: FC<MessageBlockThinkProps> = ({ block, usage, onToggleCollapse }) => {
  const [collapse, setCollapse] = useState(false);
  const reasoningTimeRange = toReasoningTimeRange(block.reasoning_time);
  const reasoningDuration = (() => {
    let duration = 0;
    if (reasoningTimeRange) {
      duration = (reasoningTimeRange.end - reasoningTimeRange.start) / 1000;
    } else {
      duration = (usage.reasoning_end_time - usage.reasoning_start_time) / 1000;
    }
    return parseFloat(duration.toFixed(2));
  })();
  const isModeChange = block.extra?.mode_change !== undefined;
  const modeChangeId = block.extra?.mode_change as string;
  const trimmedContent = block.content?.trim() ?? "";
  useEffect(() => {
    let cancelled = false;
    void getThinkCollapseSetting()
      .then((val) => {
        if (!cancelled) setCollapse(val);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  const handleToggleCollapse = (newValue: boolean) => {
    setCollapse(newValue);
    void setThinkCollapseSetting(newValue);
    onToggleCollapse?.(!newValue);
  };
  return (
    <div className="overflow-hidden">
      <div className="min-h-0 overflow-hidden">
        <div className="text-xs leading-5 wrap-break-word whitespace-pre-wrap text-muted-foreground">
          {trimmedContent}
        </div>
      </div>
    </div>
  );
};
export const MessageBlockThink = MessageBlockThinkBase;
