import { useState } from "react";
import { cn } from "#shadcn/lib/utils";
import { Icon } from "@iconify/react";
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { useAgentStore } from "#/stores/ui/agent";
import type { UISession } from "#/stores/ui/session";
import AgentAvatar from "./icons/AgentAvatar";
import { formatLastActivity, getSessionModelLabel, getSessionStatusLabel, resolveSessionAgent } from "./sidebarV1Logic";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "#shadcn/components/ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "#shadcn/components/ui/context-menu";
type PinFeedbackMode = "pinning" | "unpinning";
type SessionItemRegion = "pinned" | "grouped";
type SessionStatusIcon = {
  className: string;
  icon: string;
} | null;
interface WindowSideBarSessionItemProps {
  session: UISession;
  active: boolean;
  region: SessionItemRegion;
  heroHidden?: boolean;
  heroPlaceholder?: boolean;
  forcePinDocked?: boolean;
  pinFeedbackMode?: PinFeedbackMode | null;
  searchQuery?: string;
  shortcutBadgeLabel?: string | null;
  shortcutBadgeVisible?: boolean;
  onSelect: (session: UISession) => void;
  onTogglePin: (session: UISession) => void;
  onDelete: (session: UISession) => void;
}
export default function WindowSideBarSessionItem({
  session,
  active,
  region,
  heroHidden = false,
  heroPlaceholder = false,
  forcePinDocked = false,
  pinFeedbackMode = null,
  searchQuery,
  shortcutBadgeLabel = null,
  shortcutBadgeVisible = false,
  onSelect,
  onTogglePin,
  onDelete,
}: WindowSideBarSessionItemProps) {
  const { agents } = useAgentStore();
  const [now] = useState(() => Date.now());
  const agent = resolveSessionAgent(agents, session.agentId);
  const modelLabel = getSessionModelLabel(session);
  const statusLabel = getSessionStatusLabel(session.status);
  const lastActivityLabel = formatLastActivity(session.updatedAt, now);
  const pinActionLabel = session.isPinned ? "Unpin" : "Pin";
  const deleteActionLabel = "Delete";
  const isWorking = session.status === "working";
  const pinState: "docked" | "overlay" = (() => {
    if (forcePinDocked) {
      return "docked";
    }
    if (session.isPinned || pinFeedbackMode === "unpinning") {
      return "docked";
    }
    return "overlay";
  })();
  const statusIcon: SessionStatusIcon = (() => {
    if (session.status === "working") {
      return {
        icon: "lucide:loader-2",
        className: "text-primary motion-safe:animate-spin",
      };
    }
    if (session.status === "completed") {
      return {
        icon: "lucide:check",
        className: "text-green-500",
      };
    }
    if (session.status === "error") {
      return {
        icon: "lucide:alert-circle",
        className: "text-destructive",
      };
    }
    if (session.status === "blocked") {
      return {
        icon: "lucide:clock",
        className: "text-yellow-500 motion-safe:animate-pulse",
      };
    }
    if (session.status === "new_results") {
      return {
        icon: "lucide:circle-dot",
        className: "text-blue-500",
      };
    }
    return null;
  })();
  const titleSegments = (() => {
    const title = session.title;
    const query = searchQuery?.trim();
    if (!query) {
      return [
        {
          text: title,
          match: false,
        },
      ];
    }
    const lowerTitle = title.toLowerCase();
    const lowerQuery = query.toLowerCase();
    const segments: Array<{
      text: string;
      match: boolean;
    }> = [];
    let searchIndex = 0;
    let matchIndex = lowerTitle.indexOf(lowerQuery);
    while (matchIndex !== -1) {
      if (matchIndex > searchIndex) {
        segments.push({
          text: title.slice(searchIndex, matchIndex),
          match: false,
        });
      }
      segments.push({
        text: title.slice(matchIndex, matchIndex + query.length),
        match: true,
      });
      searchIndex = matchIndex + query.length;
      matchIndex = lowerTitle.indexOf(lowerQuery, searchIndex);
    }
    if (searchIndex < title.length) {
      segments.push({
        text: title.slice(searchIndex),
        match: false,
      });
    }
    return segments.length > 0
      ? segments
      : [
          {
            text: title,
            match: false,
          },
        ];
  })();
  const shortcutBadgeTitle = shortcutBadgeLabel ? `Switch with ${shortcutBadgeLabel}` : "";
  return (
    <TooltipPrimitive.Root>
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <TooltipPrimitive.Trigger
              delay={500}
              closeDelay={0}
              render={
                <div
                  data-testid="sidebar-session-item"
                  data-agent-id={session.agentId}
                  className={cn(
                    "session-item group no-drag flex w-full select-none items-center rounded-lg px-2.5 text-left transition-colors duration-150",
                    active ? "bg-accent text-accent-foreground" : "text-foreground/80 hover:bg-accent/50",
                    heroHidden && "is-hero-hidden",
                  )}
                  data-pin-fx={pinFeedbackMode ?? undefined}
                  data-pin-placeholder={heroPlaceholder ? "true" : undefined}
                  data-pin-state={pinState}
                  data-active={String(active)}
                  data-session-region={region}
                  data-session-id={session.id}
                  role="button"
                  tabIndex={0}
                  aria-label={session.title || "Open session"}
                  aria-pressed={active}
                  onClick={() => onSelect(session)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelect(session);
                    }
                  }}
                >
                  <div className="session-content flex min-w-0 flex-1 items-center gap-1.5">
                    <span data-testid="sidebar-session-agent-icon" className="flex shrink-0 items-center">
                      <AgentAvatar agent={agent} className="size-3.5 shrink-0" fallbackClassName="rounded-sm" />
                    </span>
                    <span
                      className={`session-title min-w-0 flex-1 max-h-7 truncate text-sm${isWorking ? " session-title--loading" : ""}`}
                    >
                      <span className="session-title__label">
                        {titleSegments.map((segment, index) =>
                          segment.match ? (
                            <mark key={`${session.id}-${index}`} className="session-title__highlight">
                              {segment.text}
                            </mark>
                          ) : (
                            <span key={`${session.id}-${index}`}>{segment.text}</span>
                          ),
                        )}
                      </span>
                    </span>

                    {statusIcon && (
                      <span className="session-status shrink-0">
                        <Icon icon={statusIcon.icon} className={`h-3.5 w-3.5 ${statusIcon.className}`} />
                      </span>
                    )}
                  </div>

                  <span
                    className="right-button flex shrink-0 items-center gap-0.5"
                    data-shortcut-badge-visible={shortcutBadgeVisible ? "true" : undefined}
                  >
                    {shortcutBadgeVisible && shortcutBadgeLabel && (
                      <span
                        data-testid="sidebar-session-shortcut-badge"
                        className="shortcut-badge"
                        title={shortcutBadgeTitle}
                        aria-label={shortcutBadgeTitle}
                      >
                        {shortcutBadgeLabel}
                      </span>
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <button
                            type="button"
                            className="session-more-button flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground opacity-0 transition-opacity duration-150 hover:bg-accent/70 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/40 group-hover:opacity-100 data-popup-open:opacity-100"
                            title="More options"
                            aria-label="More options"
                            onClick={(e) => e.stopPropagation()}
                          />
                        }
                      >
                        <Icon icon="lucide:ellipsis-vertical" className="h-4 w-4" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-[9rem]">
                        <DropdownMenuItem variant="default" onClick={() => onTogglePin(session)}>
                          <Icon icon={session.isPinned ? "lucide:pin-off" : "lucide:pin"} className="size-4" />
                          {pinActionLabel}
                        </DropdownMenuItem>
                        <DropdownMenuItem variant="destructive" onClick={() => onDelete(session)}>
                          <Icon icon="lucide:trash-2" className="size-4" />
                          {deleteActionLabel}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </span>
                </div>
              }
            />
          }
        >
          <ContextMenuContent className="min-w-[9rem]">
            <ContextMenuItem onClick={() => onSelect(session)}>Open</ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => onTogglePin(session)}>
              <Icon icon={session.isPinned ? "lucide:pin-off" : "lucide:pin"} className="size-4" />
              {pinActionLabel}
            </ContextMenuItem>
            <ContextMenuItem variant="destructive" onClick={() => onDelete(session)}>
              <Icon icon="lucide:trash-2" className="size-4" />
              {deleteActionLabel}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenuTrigger>
      </ContextMenu>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Positioner side="right" align="start" sideOffset={8} className="isolate z-50">
          <TooltipPrimitive.Popup
            data-testid="sidebar-session-popover"
            className="z-50 flex min-w-48 max-w-72 flex-col gap-1.5 rounded-xl border border-border bg-popover px-3 py-2.5 text-xs text-popover-foreground shadow-lg data-closed:animate-out data-closed:fade-out-0 data-open:animate-in data-open:fade-in-0"
          >
            <p className="text-[13px] font-semibold leading-snug">{session.title || "Untitled session"}</p>
            <span data-testid="sidebar-session-popover-agent" className="flex items-center gap-2 text-muted-foreground">
              <AgentAvatar agent={agent} className="size-4 shrink-0" fallbackClassName="rounded-sm" />
              <span className="w-16 shrink-0 text-muted-foreground/70">Agent</span>
              <span className="truncate text-foreground">{agent.name}</span>
            </span>
            <span data-testid="sidebar-session-popover-model" className="flex items-center gap-2 text-muted-foreground">
              <Icon icon="lucide:box" className="size-4 shrink-0" />
              <span className="w-16 shrink-0 text-muted-foreground/70">Model</span>
              <span className="truncate text-foreground">{modelLabel ?? "Not set"}</span>
            </span>
            <span
              data-testid="sidebar-session-popover-activity"
              className="flex items-center gap-2 text-muted-foreground"
            >
              <Icon icon="lucide:clock" className="size-4 shrink-0" />
              <span className="w-16 shrink-0 text-muted-foreground/70">Last active</span>
              <span className="truncate text-foreground">{lastActivityLabel}</span>
            </span>
            <span
              data-testid="sidebar-session-popover-status"
              className="flex items-center gap-2 text-muted-foreground"
            >
              {statusIcon ? (
                <Icon icon={statusIcon.icon} className={`size-4 shrink-0 ${statusIcon.className}`} />
              ) : (
                <Icon icon="lucide:circle" className="size-4 shrink-0" />
              )}
              <span className="w-16 shrink-0 text-muted-foreground/70">Status</span>
              <span className="truncate text-foreground">{statusLabel}</span>
            </span>
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
