import { useCallback, useState, useEffect, useMemo, useRef } from "react";
import type { RefObject, ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Icon } from "@iconify/react";
import { Tooltip, TooltipContent, TooltipTrigger } from "#shadcn/components/ui/tooltip";
import { Input } from "#shadcn/components/ui/input";
import { createDeviceClient } from "#api/DeviceClient";
import { useAgentStore } from "#/stores/ui/agent";
import { useSessionStore } from "#/stores/ui/session";
import type { SessionGroup, UISession } from "#/stores/ui/session";
import { useSpotlightStore } from "#/stores/ui/spotlight";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "#shadcn/components/ui/dropdown-menu";
import AgentAvatar from "./icons/AgentAvatar";
import { collectSidebarFilterAgents, resolveSessionAgent } from "./sidebarV1Logic";
import WindowSideBarSessionItem from "./WindowSideBarSessionItem";
import WorkspaceSelector from "./WorkspaceSelector";
import ThreadSidebarList from "./threads/ThreadSidebarList";
import DeleteConversationDialog from "./DeleteConversationDialog";
import SidebarFirstPageSkeleton from "./SidebarFirstPageSkeleton";
import { isSidebarVisibleSession } from "./threads/threadSidebarLogic";
import { useLifecycleSweep } from "./threads/useLifecycleSweep";
import { useSidebarStore } from "#/stores/ui/sidebar";
import { notifySessionDeleted, useThreadSidebarStore } from "#/stores/ui/threadSidebar";
import { useThemeStore } from "#/stores/theme";
type PinFeedbackMode = "pinning" | "unpinning";
type ShortcutPlatform = "mac" | "other";
const PIN_FEEDBACK_DURATION_MS: Record<PinFeedbackMode, number> = {
  pinning: 560,
  unpinning: 460,
};
const getPinFeedbackMode = (nextPinned: boolean): PinFeedbackMode => (nextPinned ? "pinning" : "unpinning");
const getThemeIcon = (themeMode: string) => {
  switch (themeMode) {
    case "light":
      return "line-md:moon-to-sunny-outline-transition";
    case "dark":
      return "line-md:sunny-outline-to-moon-transition";
    default:
      return "line-md:monitor";
  }
};
const getThemeModeLabel = (themeMode: string) => {
  switch (themeMode) {
    case "light":
      return "Light";
    case "dark":
      return "Dark";
    default:
      return "System";
  }
};
const getShortcutBadgeLabelForSession = (platform: ShortcutPlatform, sessionId: string, sessions: Array<UISession>) => {
  const index = sessions.findIndex((s) => s.id === sessionId);
  if (index < 0 || index >= 10) {
    return null;
  }
  const digit = index === 9 ? "0" : String(index + 1);
  return platform === "mac" ? `⌘${digit}` : `Alt+${digit}`;
};
function filterSessionGroupsBySearch(
  groups: Array<SessionGroup>,
  matches: (session: UISession) => boolean,
): Array<SessionGroup> {
  return groups.flatMap((group: SessionGroup) => {
    const sessions = group.sessions.filter(matches);
    return sessions.length > 0
      ? [
          {
            ...group,
            sessions,
          },
        ]
      : [];
  });
}
function collectVisibleShortcutSessions(input: {
  collapsed: boolean;
  pinnedSessions: Array<UISession>;
  isPinnedSectionCollapsed: boolean;
  filteredGroups: Array<SessionGroup>;
  isGroupCollapsed: (group: SessionGroup) => boolean;
}): Array<UISession> {
  const { collapsed, pinnedSessions, isPinnedSectionCollapsed, filteredGroups, isGroupCollapsed } = input;
  if (collapsed) {
    return [];
  }
  const sessionsList: Array<UISession> = [];
  if (!isPinnedSectionCollapsed) {
    sessionsList.push(...pinnedSessions);
  }
  for (const group of filteredGroups) {
    if (!isGroupCollapsed(group)) {
      sessionsList.push(...group.sessions);
    }
  }
  return sessionsList.slice(0, 10);
}
const createShortcutKeyHandlers = (input: {
  shortcutPlatform: ShortcutPlatform;
  collapsed: boolean;
  visibleShortcutSessions: Array<UISession>;
  onSelectSession: (sessionId: string) => void;
  setShowShortcutBadges: (show: boolean) => void;
  shortcutBadgeTimerRef: RefObject<number | null>;
}) => {
  const {
    shortcutPlatform,
    collapsed,
    visibleShortcutSessions,
    onSelectSession,
    setShowShortcutBadges,
    shortcutBadgeTimerRef,
  } = input;
  const handleKeydown = (event: KeyboardEvent) => {
    const modKey = shortcutPlatform === "mac" ? "Meta" : "Alt";
    const isModPressed = shortcutPlatform === "mac" ? event.metaKey : event.altKey;
    if (event.key === modKey && !event.repeat) {
      shortcutBadgeTimerRef.current = window.setTimeout(() => {
        shortcutBadgeTimerRef.current = null;
        if (!collapsed && visibleShortcutSessions.length > 0) {
          setShowShortcutBadges(true);
        }
      }, 500);
    }
    if (/^[0-9]$/.test(event.key) && isModPressed && !event.repeat) {
      event.preventDefault();
      const digit = event.key;
      const shortcutIndex = digit === "0" ? 9 : Number(digit) - 1;
      const targetSession = visibleShortcutSessions[shortcutIndex];
      if (targetSession) {
        void onSelectSession(targetSession.id);
      }
    }
  };
  const handleKeyup = (event: KeyboardEvent) => {
    const modKey = shortcutPlatform === "mac" ? "Meta" : "Alt";
    if (event.key === modKey) {
      setShowShortcutBadges(false);
      if (shortcutBadgeTimerRef.current) {
        window.clearTimeout(shortcutBadgeTimerRef.current);
        shortcutBadgeTimerRef.current = null;
      }
    }
  };
  const handleBlur = () => {
    setShowShortcutBadges(false);
  };
  return { handleKeydown, handleKeyup, handleBlur };
};
const deviceClient = createDeviceClient();

/**
 * The left sidebar. Two modes:
 *  - **Thread sidebar (experiment on)**: a t3code-style column with a
 *    clearable search + New-thread header and Pinned / Working / Active / Snoozed /
 *    Settled lifecycle sections (docs/features/thread-sidebar-v3).
 *  - **Original (experiment off)**: the agent / project / date history
 *    grouping with a search and grouped rows.
 *
 * In both modes, the dedicated left icon rail is gone — agent chips, the
 * project selector, etc. live inside the column itself — and a horizontal
 * utility bar sits at the bottom of the column. When the sidebar is
 * collapsed, a minimal icon rail replaces the empty strip (expand, new chat,
 * attention indicator, theme / settings / usage).
 */
export default function WindowSideBar() {
  const navigate = useNavigate();
  const agentStore = useAgentStore();
  const sessionStore = useSessionStore();
  const sidebarStore = useSidebarStore();
  const spotlightStore = useSpotlightStore();
  const themeStore = useThemeStore();
  const threadSidebar = useThreadSidebarStore();
  // Settle → archive → delete timers run here (not in the list) so they keep
  // running while the sidebar is collapsed.
  useLifecycleSweep(threadSidebar.enabled);
  const collapsed = sidebarStore.collapsed;
  const [sessionSearchQuery, setSessionSearchQuery] = useState("");
  const [isPinnedSectionCollapsed, setIsPinnedSectionCollapsed] = useState(false);
  const [collapsedGroupIds, setCollapsedGroupIds] = useState<Set<string>>(new Set());
  const [deleteTargetSession, setDeleteTargetSession] = useState<UISession | null>(null);
  const [pinFeedbackSessionId, setPinFeedbackSessionId] = useState<string | null>(null);
  const [pinFeedbackMode, setPinFeedbackMode] = useState<PinFeedbackMode | null>(null);
  const [shortcutPlatform, setShortcutPlatform] = useState<ShortcutPlatform>(
    navigator.platform.toLowerCase().includes("mac") ? "mac" : "other",
  );
  const [showShortcutBadges, setShowShortcutBadges] = useState(false);
  /** Row order published by the experiment list — the exact rendered rows. */
  const [threadVisibleRows, setThreadVisibleRows] = useState<Array<UISession>>([]);
  const sessionListRef = useRef<HTMLDivElement | null>(null);
  const pinFeedbackTimerRef = useRef<number | null>(null);
  const sessionListScrollFrameRef = useRef<number | null>(null);
  const shortcutBadgeTimerRef = useRef<number | null>(null);
  const themeIcon = getThemeIcon(themeStore.themeMode);
  const themeModeLabel = getThemeModeLabel(themeStore.themeMode);

  // The original sidebar shows every agent by default and filters by the
  // explicit toolbar selection instead of following the active session.
  const [filterAgentId, setFilterAgentId] = useState<string | null>(null);
  const filterAgents = useMemo(
    () => collectSidebarFilterAgents(agentStore.agents, sessionStore.sessions),
    [agentStore.agents, sessionStore.sessions],
  );
  const activeFilterAgentId =
    filterAgentId && filterAgents.some((agent) => agent.id === filterAgentId) ? filterAgentId : null;
  const activeFilterAgent = activeFilterAgentId ? resolveSessionAgent(filterAgents, activeFilterAgentId) : null;
  const normalizedSearchQuery = sessionSearchQuery.trim().toLowerCase();
  const matchesSessionSearch = (session: UISession) => {
    if (!normalizedSearchQuery) {
      return true;
    }
    return session.title.toLowerCase().includes(normalizedSearchQuery);
  };
  const pinnedSessions = sessionStore.getPinnedSessions(activeFilterAgentId).filter(matchesSessionSearch);
  const filteredGroups = filterSessionGroupsBySearch(
    sessionStore.getFilteredGroups(activeFilterAgentId),
    matchesSessionSearch,
  );
  const getGroupIdentifier = (group: SessionGroup) => group.id;
  const getGroupLabel = (group: SessionGroup) => group.labelKey ?? group.label;
  const isGroupCollapsed = (group: SessionGroup) => collapsedGroupIds.has(getGroupIdentifier(group));
  const handleSessionClick = (session: { id: string }) => {
    void sessionStore.selectSession(session.id);
  };
  const handleNewChat = () => {
    void sessionStore.startNewConversation({
      refresh: true,
    });
  };
  const openSettings = () => {
    void navigate({
      to: "/settings/overview",
    });
  };
  const openUsage = () => {
    void navigate({
      to: "/usage",
    });
  };
  const openTriggers = () => {
    void navigate({
      to: "/triggers",
    });
  };
  const togglePinnedSection = () => {
    setIsPinnedSectionCollapsed((prev) => !prev);
  };
  const toggleGroup = (group: SessionGroup) => {
    const groupId = getGroupIdentifier(group);
    setCollapsedGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  };
  const handleTogglePin = async (session: UISession) => {
    const nextPinned = !session.isPinned;
    await sessionStore.toggleSessionPinned(session.id, nextPinned);
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    setPinFeedbackSessionId(session.id);
    const mode = getPinFeedbackMode(nextPinned);
    setPinFeedbackMode(mode);
    if (pinFeedbackTimerRef.current) {
      window.clearTimeout(pinFeedbackTimerRef.current);
    }
    pinFeedbackTimerRef.current = window.setTimeout(() => {
      setPinFeedbackSessionId(null);
      setPinFeedbackMode(null);
      pinFeedbackTimerRef.current = null;
    }, PIN_FEEDBACK_DURATION_MS[mode]);
  };
  const openDeleteDialog = (session: UISession) => {
    setDeleteTargetSession(session);
  };
  const handleDeleteConfirm = async () => {
    if (!deleteTargetSession) {
      return;
    }
    try {
      await sessionStore.deleteSession(deleteTargetSession.id);
      notifySessionDeleted(deleteTargetSession.id);
    } catch {}
    setDeleteTargetSession(null);
  };
  const handleSessionListScroll = () => {
    if (sessionListScrollFrameRef.current !== null) {
      return;
    }
    sessionListScrollFrameRef.current = window.requestAnimationFrame(() => {
      sessionListScrollFrameRef.current = null;
      const listElement = sessionListRef.current;
      if (!listElement || sessionStore.loadingMore || !sessionStore.hasMore) {
        return;
      }
      const distanceToBottom = listElement.scrollHeight - listElement.scrollTop - listElement.clientHeight;
      if (distanceToBottom <= 96) {
        void sessionStore.loadNextPage();
      }
    });
  };
  const handleThreadVisibleRowsChange = useCallback((rows: Array<UISession>) => setThreadVisibleRows(rows), []);
  const visibleShortcutSessions = useMemo(() => {
    if (threadSidebar.enabled) {
      // Experiment mode: shortcut targets come from the rows the list
      // actually renders (published via onVisibleRowsChange) — search-aware,
      // shelf-expanded-only, and always in sync with the live clock.
      if (collapsed) {
        return [];
      }
      return threadVisibleRows.slice(0, 10);
    }
    return collectVisibleShortcutSessions({
      collapsed,
      pinnedSessions,
      isPinnedSectionCollapsed,
      filteredGroups,
      isGroupCollapsed,
    });
  }, [
    threadSidebar.enabled,
    collapsed,
    threadVisibleRows,
    pinnedSessions,
    isPinnedSectionCollapsed,
    filteredGroups,
    isGroupCollapsed,
  ]);
  useEffect(() => {
    const { handleKeydown, handleKeyup, handleBlur } = createShortcutKeyHandlers({
      shortcutPlatform,
      collapsed,
      visibleShortcutSessions,
      onSelectSession: (sessionId) => sessionStore.selectSession(sessionId),
      setShowShortcutBadges,
      shortcutBadgeTimerRef,
    });
    window.addEventListener("keydown", handleKeydown);
    window.addEventListener("keyup", handleKeyup);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeydown);
      window.removeEventListener("keyup", handleKeyup);
      window.removeEventListener("blur", handleBlur);
    };
  }, [
    shortcutPlatform,
    collapsed,
    visibleShortcutSessions,
    sessionStore,
    setShowShortcutBadges,
    shortcutBadgeTimerRef,
  ]);
  useEffect(() => {
    void deviceClient.getDeviceInfo().then((info) => {
      setShortcutPlatform(info.platform === "darwin" ? "mac" : "other");
    });
  }, []);
  useEffect(() => {
    return () => {
      if (sessionListScrollFrameRef.current) {
        window.cancelAnimationFrame(sessionListScrollFrameRef.current);
      }
      if (pinFeedbackTimerRef.current) {
        window.clearTimeout(pinFeedbackTimerRef.current);
      }
    };
  }, []);
  const getShortcutBadge = useCallback(
    (sessionId: string) =>
      showShortcutBadges ? getShortcutBadgeLabelForSession(shortcutPlatform, sessionId, visibleShortcutSessions) : null,
    [showShortcutBadges, shortcutPlatform, visibleShortcutSessions],
  );
  const hasShortcutBadge = useCallback(
    (sessionId: string) => showShortcutBadges && visibleShortcutSessions.some((s) => s.id === sessionId),
    [showShortcutBadges, visibleShortcutSessions],
  );
  // Collapsed-rail attention indicator: pending approval first, then working.
  // Sidebar visibility rules apply — drafts and subagent sessions never light
  // the rail (the sidebar does not render them).
  const railAttention = useMemo(() => {
    let blocked: UISession | null = null;
    let working: UISession | null = null;
    let blockedCount = 0;
    let workingCount = 0;
    for (const session of sessionStore.sessions) {
      if (!isSidebarVisibleSession(session)) {
        continue;
      }
      if (session.status === "blocked") {
        blockedCount += 1;
        if (blocked === null) {
          blocked = session;
        }
      } else if (session.status === "working") {
        workingCount += 1;
        if (working === null) {
          working = session;
        }
      }
    }
    if (blocked) {
      return { kind: "blocked" as const, count: blockedCount, sessionId: blocked.id };
    }
    if (working) {
      return { kind: "working" as const, count: workingCount, sessionId: working.id };
    }
    return null;
  }, [sessionStore.sessions]);
  // Plain handler (no memoization needed — the rail is not memoized).
  const handleRailAttentionClick = () => {
    if (!railAttention) {
      return;
    }
    sidebarStore.setCollapsed(false);
    void sessionStore.selectSession(railAttention.sessionId);
  };
  return (
    <>
      <div
        data-testid="window-sidebar"
        className={`window-sidebar-shell relative flex flex-col h-full shrink-0 overflow-hidden bg-sidebar window-drag-region${collapsed ? " w-12" : " w-[288px]"}`}
      >
        <div
          data-testid="window-sidebar-session-column"
          className={`window-sidebar-session-column window-no-drag-region flex min-h-0 flex-1 flex-col min-w-0 transition-[opacity,transform] duration-[var(--dc-motion-default)] ease-[var(--dc-ease-out-express)]${collapsed ? " pointer-events-none translate-x-1.5 opacity-0" : " translate-x-0 opacity-100"}`}
          aria-hidden={collapsed ? true : undefined}
          inert={collapsed ? true : undefined}
        >
          {threadSidebar.enabled ? (
            <>
              {!collapsed && (
                <div className="px-3 pt-2 pb-1 shrink-0">
                  <WorkspaceSelector />
                </div>
              )}
              <ThreadSidebarList
                getShortcutBadge={getShortcutBadge}
                onVisibleRowsChange={handleThreadVisibleRowsChange}
              />
            </>
          ) : (
            <>
              {!collapsed && (
                <div className="px-3 pt-2 pb-1 shrink-0">
                  <WorkspaceSelector />
                </div>
              )}

              <SidebarSessionToolbar
                filterAgents={filterAgents}
                filterAgent={activeFilterAgent}
                onFilterAgentChange={setFilterAgentId}
                groupMode={sessionStore.groupMode}
                onToggleGroupMode={() => sessionStore.toggleGroupMode()}
                onNewChat={handleNewChat}
              />

              {!collapsed && <SidebarSearchBox query={sessionSearchQuery} onQueryChange={setSessionSearchQuery} />}

              {!sessionStore.hasLoadedInitialPage && sessionStore.loading && <SidebarFirstPageSkeleton />}

              {sessionStore.hasLoadedInitialPage && pinnedSessions.length === 0 && filteredGroups.length === 0 && (
                <SidebarEmptyState hasQuery={Boolean(sessionSearchQuery)} />
              )}

              <div
                ref={sessionListRef}
                className="session-list min-h-0 flex-1 overflow-y-auto px-1.5"
                onScroll={handleSessionListScroll}
              >
                {pinnedSessions.length > 0 && (
                  <SessionGroupSection
                    groupId="__pinned__"
                    label="Pinned"
                    wrapperClassName="pt-2"
                    isCollapsed={isPinnedSectionCollapsed}
                    onToggle={togglePinnedSection}
                  >
                    <SidebarSessionItems
                      sessions={pinnedSessions}
                      region="pinned"
                      activeSessionId={sessionStore.activeSessionId}
                      pinFeedbackSessionId={pinFeedbackSessionId}
                      pinFeedbackMode={pinFeedbackMode}
                      searchQuery={sessionSearchQuery}
                      getShortcutBadge={getShortcutBadge}
                      hasShortcutBadge={hasShortcutBadge}
                      onSelect={handleSessionClick}
                      onTogglePin={handleTogglePin}
                      onDelete={openDeleteDialog}
                    />
                  </SessionGroupSection>
                )}

                {filteredGroups.map((group) => (
                  <SessionGroupSection
                    key={getGroupIdentifier(group)}
                    groupId={getGroupIdentifier(group)}
                    label={getGroupLabel(group)}
                    buttonClassName="mt-2 "
                    isCollapsed={isGroupCollapsed(group)}
                    onToggle={() => toggleGroup(group)}
                  >
                    <SidebarSessionItems
                      sessions={group.sessions}
                      region="grouped"
                      activeSessionId={sessionStore.activeSessionId}
                      pinFeedbackSessionId={pinFeedbackSessionId}
                      pinFeedbackMode={pinFeedbackMode}
                      searchQuery={sessionSearchQuery}
                      getShortcutBadge={getShortcutBadge}
                      hasShortcutBadge={hasShortcutBadge}
                      onSelect={handleSessionClick}
                      onTogglePin={handleTogglePin}
                      onDelete={openDeleteDialog}
                    />
                  </SessionGroupSection>
                ))}

                {sessionStore.loadingMore && (
                  <div className="px-2 py-3 text-center text-xs text-muted-foreground/70">Loading...</div>
                )}
              </div>
            </>
          )}
        </div>

        {collapsed && (
          <div className="absolute inset-0 z-10">
            <SidebarCollapsedRail
              themeIcon={themeIcon}
              themeModeLabel={themeModeLabel}
              onCycleTheme={() => themeStore.cycleTheme()}
              onExpand={() => sidebarStore.setCollapsed(false)}
              onNewChat={handleNewChat}
              onOpenSettings={openSettings}
              onOpenUsage={openUsage}
              onOpenTriggers={openTriggers}
              attention={railAttention}
              onAttentionClick={handleRailAttentionClick}
            />
          </div>
        )}

        {!collapsed && (
          <SidebarBottomUtilityBar
            showSearchButton={!threadSidebar.enabled}
            spotlightOpen={spotlightStore.open}
            onToggleSpotlight={() => spotlightStore.toggleSpotlight()}
            themeIcon={themeIcon}
            themeModeLabel={themeModeLabel}
            onCycleTheme={() => themeStore.cycleTheme()}
            collapsed={collapsed}
            onToggleSidebar={() => sidebarStore.toggleSidebar()}
            onOpenSettings={openSettings}
            onOpenUsage={openUsage}
            onOpenTriggers={openTriggers}
          />
        )}
      </div>

      <DeleteConversationDialog
        open={deleteTargetSession !== null}
        onCancel={() => setDeleteTargetSession(null)}
        onConfirm={() => void handleDeleteConfirm()}
      />
    </>
  );
}
interface SidebarSessionToolbarProps {
  filterAgents: Array<ReturnType<typeof resolveSessionAgent>>;
  filterAgent: ReturnType<typeof resolveSessionAgent> | null;
  onFilterAgentChange: (agentId: string | null) => void;
  groupMode: string;
  onToggleGroupMode: () => void;
  onNewChat: () => void;
}

/** Agent filter with the group-mode toggle and new-chat buttons. */
function SidebarSessionToolbar({
  filterAgents,
  filterAgent,
  onFilterAgentChange,
  groupMode,
  onToggleGroupMode,
  onNewChat,
}: SidebarSessionToolbarProps) {
  return (
    <div className="flex items-center justify-between gap-1 px-3 h-10 shrink-0">
      <SidebarAgentFilter agents={filterAgents} selectedAgent={filterAgent} onChange={onFilterAgentChange} />
      <div className="flex items-center gap-0.5">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                className={`flex items-center justify-center w-7 h-7 rounded-md transition-colors duration-150${groupMode === "project" ? " text-foreground bg-accent/80" : " text-muted-foreground hover:text-foreground hover:bg-accent/50"}`}
                onClick={onToggleGroupMode}
              />
            }
          >
            <Icon icon="hugeicons:folder-kanban" className="w-4 h-4" />
          </TooltipTrigger>
          <TooltipContent>{groupMode === "project" ? "Group by Date" : "Group by Project"}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                data-testid="app-new-chat-button"
                className="flex items-center justify-center w-7 h-7 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent/50 transition-colors duration-150"
                onClick={onNewChat}
              />
            }
          >
            <Icon icon="uil:plus" className="w-4 h-4" />
          </TooltipTrigger>
          <TooltipContent>New Chat</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}
interface SidebarAgentFilterProps {
  agents: Array<ReturnType<typeof resolveSessionAgent>>;
  selectedAgent: ReturnType<typeof resolveSessionAgent> | null;
  onChange: (agentId: string | null) => void;
}

/** Compact "All agents" / per-agent filter dropdown for the v1 sidebar. */
function SidebarAgentFilter({ agents, selectedAgent, onChange }: SidebarAgentFilterProps) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            data-testid="sidebar-agent-filter"
            data-agent-id={selectedAgent?.id ?? "all"}
            className="group flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-sm font-medium text-foreground transition-colors duration-150 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/40"
            aria-label={`Filter sessions by agent: ${selectedAgent?.name ?? "All agents"}`}
            aria-haspopup="menu"
          />
        }
      >
        {selectedAgent ? (
          <AgentAvatar agent={selectedAgent} className="size-4 shrink-0" fallbackClassName="rounded-md" />
        ) : (
          <Icon icon="uil:layers" className="size-4 shrink-0 text-muted-foreground/80" />
        )}
        <span className="min-w-0 truncate">{selectedAgent?.name ?? "All agents"}</span>
        <Icon
          icon="lucide:chevron-down"
          className="size-3 shrink-0 text-muted-foreground/70 transition-transform duration-150 group-data-[popup-open]:rotate-180"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-xs">Filter by agent</DropdownMenuLabel>
          <DropdownMenuItem
            data-testid="sidebar-agent-filter-option-all"
            onClick={() => onChange(null)}
            className={selectedAgent === null ? "bg-accent/60" : ""}
          >
            <Icon icon="uil:layers" className="size-4 shrink-0 text-muted-foreground/80" />
            <span className="flex-1 truncate">All agents</span>
            {selectedAgent === null && <Icon icon="lucide:check" className="size-3.5 text-muted-foreground" />}
          </DropdownMenuItem>
          {agents.map((agent) => {
            const active = selectedAgent?.id === agent.id;
            return (
              <DropdownMenuItem
                key={agent.id}
                data-testid={`sidebar-agent-filter-option-${agent.id}`}
                onClick={() => onChange(agent.id)}
                className={active ? "bg-accent/60" : ""}
              >
                <AgentAvatar agent={agent} className="size-4 shrink-0" fallbackClassName="rounded-md" />
                <span className="flex-1 truncate">{agent.name}</span>
                {active && <Icon icon="lucide:check" className="size-3.5 text-muted-foreground" />}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface SidebarSearchBoxProps {
  query: string;
  onQueryChange: (query: string) => void;
}

/** Conversation search field with a clear button. */
function SidebarSearchBox({ query, onQueryChange }: SidebarSearchBoxProps) {
  return (
    <div data-testid="window-sidebar-search" className="window-no-drag-region px-3 pb-2">
      <div className="relative">
        <Icon
          icon="lucide:search"
          className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/70"
        />
        <Input
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          className="h-8 rounded-xl border-0 bg-muted/60 pl-8 pr-8 text-xs shadow-none focus-visible:ring-1 focus-visible:ring-primary/30"
          placeholder="Search conversations..."
          aria-label="Search conversations"
          autoComplete="off"
          spellCheck={false}
        />
        {query && (
          <button
            type="button"
            className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground"
            title="Clear"
            aria-label="Clear"
            onClick={() => onQueryChange("")}
          >
            <Icon icon="lucide:x" className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

/** Empty state for the original session list (first-page skeleton is shared via SidebarFirstPageSkeleton). */
function SidebarEmptyState({ hasQuery }: { hasQuery: boolean }) {
  return (
    <div className="flex flex-col items-center justify-center h-full px-4 text-center">
      <Icon icon="lucide:message-square-plus" className="w-8 h-8 text-muted-foreground/40 mb-3" />
      <p className="text-sm text-muted-foreground/60">
        {hasQuery ? "No matching conversations" : "No conversations yet"}
      </p>
      <p className="text-xs text-muted-foreground/40 mt-1">
        {hasQuery ? "Try a different search term" : "Start a new chat to begin"}
      </p>
    </div>
  );
}
interface SessionGroupSectionProps {
  groupId: string;
  label: string;
  wrapperClassName?: string;
  buttonClassName?: string;
  isCollapsed: boolean;
  onToggle: () => void;
  children: ReactNode;
}

/** Collapsible folder-style section: header toggle plus session rows. */
function SessionGroupSection({
  groupId,
  label,
  wrapperClassName,
  buttonClassName,
  isCollapsed,
  onToggle,
  children,
}: SessionGroupSectionProps) {
  return (
    <div className={wrapperClassName}>
      <button
        type="button"
        className={`${buttonClassName ?? ""}flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent/40 hover:text-foreground`}
        data-group-id={groupId}
        aria-expanded={!isCollapsed}
        onClick={onToggle}
      >
        <span className="shrink-0 size-6 flex items-center justify-center">
          <Icon icon={isCollapsed ? "hugeicons:folder-01" : "hugeicons:folder-open"} className="size-4" />
        </span>
        <span className="truncate">{label}</span>
      </button>
      {!isCollapsed && children}
    </div>
  );
}
interface SidebarSessionItemsProps {
  sessions: Array<UISession>;
  region: "pinned" | "grouped";
  activeSessionId: string | null;
  pinFeedbackSessionId: string | null;
  pinFeedbackMode: PinFeedbackMode | null;
  searchQuery: string;
  getShortcutBadge: (sessionId: string) => string | null;
  hasShortcutBadge: (sessionId: string) => boolean;
  onSelect: (session: { id: string }) => void;
  onTogglePin: (session: UISession) => void;
  onDelete: (session: UISession) => void;
}

/** Maps sessions onto WindowSideBarSessionItem rows. */
function SidebarSessionItems({
  sessions,
  region,
  activeSessionId,
  pinFeedbackSessionId,
  pinFeedbackMode,
  searchQuery,
  getShortcutBadge,
  hasShortcutBadge,
  onSelect,
  onTogglePin,
  onDelete,
}: SidebarSessionItemsProps) {
  return (
    <div className="space-y-0.5">
      {sessions.map((session) => (
        <WindowSideBarSessionItem
          key={region === "pinned" ? `pinned-${session.id}` : session.id}
          session={session}
          active={activeSessionId === session.id}
          region={region}
          pinFeedbackMode={pinFeedbackSessionId === session.id ? pinFeedbackMode : null}
          searchQuery={searchQuery}
          shortcutBadgeLabel={getShortcutBadge(session.id)}
          shortcutBadgeVisible={hasShortcutBadge(session.id)}
          onSelect={onSelect}
          onTogglePin={onTogglePin}
          onDelete={onDelete}
        />
      ))}
    </div>
  );
}
interface SidebarBottomUtilityBarProps {
  showSearchButton: boolean;
  spotlightOpen: boolean;
  onToggleSpotlight: () => void;
  themeIcon: string;
  themeModeLabel: string;
  onCycleTheme: () => void;
  collapsed: boolean;
  onToggleSidebar: () => void;
  onOpenSettings: () => void;
  onOpenUsage: () => void;
  onOpenTriggers: () => void;
}

/** Horizontal utility bar pinned to the bottom of the sidebar. */
function SidebarBottomUtilityBar(props: SidebarBottomUtilityBarProps) {
  const {
    showSearchButton,
    spotlightOpen,
    onToggleSpotlight,
    themeIcon,
    themeModeLabel,
    onCycleTheme,
    collapsed,
    onToggleSidebar,
    onOpenSettings,
    onOpenUsage,
    onOpenTriggers,
  } = props;
  return (
    <div
      data-testid="window-sidebar-bottom-bar"
      className="window-no-drag-region flex shrink-0 items-center justify-around border-t border-border/40 px-1 py-1.5"
    >
      {/* With the thread sidebar enabled the inline search field is the single
          search affordance; the Spotlight palette stays reachable via its
          keyboard shortcut (docs/features/thread-sidebar-t3-parity). */}
      {showSearchButton && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150 ${spotlightOpen ? "bg-accent/60 text-foreground" : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"}`}
                title="Search"
                onClick={onToggleSpotlight}
              />
            }
          >
            <Icon icon="uil:search" className="h-4 w-4" />
          </TooltipTrigger>
          <TooltipContent side="top">Search</TooltipContent>
        </Tooltip>
      )}

      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-testid="window-sidebar-theme-toggle"
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-accent/40 hover:text-foreground"
              onClick={onCycleTheme}
            />
          }
        >
          <span className="theme-icon-wrap">
            <Icon key={themeIcon} icon={themeIcon} className="theme-icon" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">Theme · {themeModeLabel}</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-testid="window-sidebar-toggle"
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-accent/40 hover:text-foreground"
              onClick={onToggleSidebar}
            />
          }
        >
          <Icon icon={collapsed ? "lucide:panel-left-open" : "lucide:panel-left-close"} className="h-4 w-4" />
        </TooltipTrigger>
        <TooltipContent side="top">{collapsed ? "Expand Sidebar" : "Collapse Sidebar"}</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-testid="app-settings-button"
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-accent/40 hover:text-foreground"
              title="Settings"
              onClick={onOpenSettings}
            />
          }
        >
          <Icon icon="uil:setting" className="h-4 w-4" />
        </TooltipTrigger>
        <TooltipContent side="top">Settings</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-testid="app-usage-button"
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-accent/40 hover:text-foreground"
              title="Usage"
              onClick={onOpenUsage}
            />
          }
        >
          <Icon icon="lucide:chart-column" className="h-4 w-4" />
        </TooltipTrigger>
        <TooltipContent side="top">Usage</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-testid="app-triggers-button"
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-accent/40 hover:text-foreground"
              title="Triggers"
              onClick={onOpenTriggers}
            />
          }
        >
          <Icon icon="lucide:zap" className="h-4 w-4" />
        </TooltipTrigger>
        <TooltipContent side="top">Triggers</TooltipContent>
      </Tooltip>
    </div>
  );
}
interface SidebarCollapsedRailProps {
  themeIcon: string;
  themeModeLabel: string;
  onCycleTheme: () => void;
  onExpand: () => void;
  onNewChat: () => void;
  onOpenSettings: () => void;
  onOpenUsage: () => void;
  onOpenTriggers: () => void;
  attention: {
    kind: "blocked" | "working";
    count: number;
    sessionId: string;
  } | null;
  onAttentionClick: () => void;
}

/** Vertical icon rail shown while the sidebar is collapsed (both modes). */
function SidebarCollapsedRail({
  themeIcon,
  themeModeLabel,
  onCycleTheme,
  onExpand,
  onNewChat,
  onOpenSettings,
  onOpenUsage,
  onOpenTriggers,
  attention,
  onAttentionClick,
}: SidebarCollapsedRailProps) {
  const railButtonClassName =
    "flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-accent/40 hover:text-foreground";
  return (
    <div
      data-testid="sidebar-rail"
      className="window-no-drag-region flex h-full w-full flex-col items-center gap-1 py-2"
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-testid="window-sidebar-toggle"
              className={railButtonClassName}
              onClick={onExpand}
            />
          }
        >
          <Icon icon="lucide:panel-left-open" className="h-4 w-4" />
        </TooltipTrigger>
        <TooltipContent side="right">Expand Sidebar</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-testid="app-new-chat-button"
              className={railButtonClassName}
              onClick={onNewChat}
            />
          }
        >
          <Icon icon="uil:plus" className="h-4 w-4" />
        </TooltipTrigger>
        <TooltipContent side="right">New Chat</TooltipContent>
      </Tooltip>
      {attention && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-testid="sidebar-rail-attention"
                className={`relative flex h-8 w-8 items-center justify-center rounded-md transition-colors duration-150 hover:bg-accent/40 ${railButtonClassName}`}
                onClick={onAttentionClick}
              />
            }
          >
            <Icon
              icon={attention.kind === "blocked" ? "lucide:circle-alert" : "lucide:circle-dashed"}
              className={`h-4 w-4 ${
                attention.kind === "blocked"
                  ? "text-amber-500"
                  : "text-primary animate-pulse motion-reduce:animate-none"
              }`}
            />
            {attention.count > 1 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-0.5 text-[9px] font-medium tabular-nums text-accent-foreground">
                {attention.count}
              </span>
            )}
          </TooltipTrigger>
          <TooltipContent side="right">
            {attention.kind === "blocked" ? `${attention.count} pending approval` : `${attention.count} working`}
          </TooltipContent>
        </Tooltip>
      )}
      <div className="mt-auto flex flex-col items-center gap-1">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-testid="window-sidebar-theme-toggle"
                className={railButtonClassName}
                onClick={onCycleTheme}
              />
            }
          >
            <span className="theme-icon-wrap">
              <Icon key={themeIcon} icon={themeIcon} className="theme-icon" />
            </span>
          </TooltipTrigger>
          <TooltipContent side="right">Theme · {themeModeLabel}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-testid="app-settings-button"
                className={railButtonClassName}
                onClick={onOpenSettings}
              />
            }
          >
            <Icon icon="uil:setting" className="h-4 w-4" />
          </TooltipTrigger>
          <TooltipContent side="right">Settings</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-testid="app-usage-button"
                className={railButtonClassName}
                onClick={onOpenUsage}
              />
            }
          >
            <Icon icon="lucide:chart-column" className="h-4 w-4" />
          </TooltipTrigger>
          <TooltipContent side="right">Usage</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-testid="app-triggers-button"
                className={railButtonClassName}
                onClick={onOpenTriggers}
              />
            }
          >
            <Icon icon="lucide:zap" className="h-4 w-4" />
          </TooltipTrigger>
          <TooltipContent side="right">Triggers</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}
