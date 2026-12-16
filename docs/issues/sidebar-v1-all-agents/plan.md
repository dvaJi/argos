# Implementation

- **Sidebar scope**: remove the agent id derived from the active session / `selectedAgentId` in `WindowSideBar`. Keep a
  local `filterAgentId` (null = all agents) and pass it to `getPinnedSessions` / `getFilteredGroups`. The session store
  already treats `null` as all agents, so its grouping/filtering contract stays unchanged and pinned rows obey the same
  filter as grouped rows.
- **Agent filter control**: replace the toolbar's static agent-name label with a dropdown backed by
  `collectSidebarFilterAgents`. Options are enabled agents plus any agent referenced by a visible regular session
  (with a display-only fallback for unknown ids). The dropdown is independent of the topbar `AgentSwitcher`.
- **Row icon**: `WindowSideBarSessionItem` resolves its agent via `resolveSessionAgent` and renders the shared
  `AgentAvatar` before the title. Unknown agents fall back to a monogram/terminal-style avatar rather than a blank slot.
- **Hover details**: wrap the existing context-menu row in a Base UI tooltip root (same pattern as the experimental
  `ThreadSidebarRow`) with a 500 ms delay. The popover shows title, agent, model (`provider/model`; ACP uses the model id),
  relative last activity from `updatedAt`, and a readable status label.
- **Helpers**: pure helpers (`collectSidebarFilterAgents`, `resolveSessionAgent`, `getSessionModelLabel`,
  `getSessionStatusLabel`, `formatLastActivity`) live in `sidebarV1Logic.ts` so they can be unit-tested without mounting
  the sidebar.
- **Tests**: `WindowSideBar.test.tsx` mounts the v1 sidebar with two agents to verify all-agent listing, agent icons,
  dropdown filtering without touching global selection, and the details popover; `sidebarV1Logic.test.ts` covers option
  collection and label formatting.
