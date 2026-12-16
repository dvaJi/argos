# Sidebar v1: all agents per project

The original desktop sidebar (`thread_sidebar_enabled` off) is scoped to the active or globally selected agent. That
fragments the history: sessions from other agents disappear whenever the user opens or selects a thread, and project
groups only contain one agent's work. The sidebar should be a by-project view of all agents with an explicit filter.

## User need

- See every agent's regular sessions in one project-grouped history by default.
- Narrow the history to one agent from a sidebar control without changing the active/selected agent used for new chats.
- Recognize which agent owns a session at a glance.
- Hover (or focus) a session to see its agent, model, last activity and status.

## Acceptance criteria

- **AC1** With the v1 sidebar open, sessions from all agents are listed regardless of the active session's agent or
  `agentStore.selectedAgentId`.
- **AC2** Sessions remain grouped by project (the existing project/date toggle is preserved and still defaults to
  project grouping).
- **AC3** The toolbar shows an agent filter defaulting to "All agents". Choosing an agent filters both pinned and
  grouped sessions to that agent; choosing "All agents" restores every agent. Filtering never mutates
  `selectedAgentId` or switches the active session.
- **AC4** Every v1 session row shows its owning agent's avatar/icon, with a stable fallback for unknown or not-yet-loaded
  agent ids.
- **AC5** Hovering or focusing a v1 session row shows a details popover with the title, agent, model, last activity and
  status. Missing model data shows a readable fallback instead of blank content.
- **AC6** Filter options include enabled agents plus agents that still own visible sessions, including historical
  sessions owned by disabled or removed agents.
