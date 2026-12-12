# Orchestrator tools (orchestrator phase 5)

## User need

The orchestrator agent could list sessions, send to an existing one, steer and stop. It
could not do a full delegation loop:

- **No way to start work in a fresh, isolated place.** It could only message sessions that
  already existed, and had no way to give a delegate its own git worktree.
- **No way to wait for a result.** After sending, it had to poll `argos_session_get`, and a
  permission prompt in the delegate looked the same as "still working".
- **No way to track delegated work.** Tasks could be created but not updated, and nothing
  tied a task to the sessions working on it.
- **Retries could send twice.** A repeated tool call delivered the message again.
- **Safety gaps:**
  - an orchestrator could message, steer, stop, or wait on its own session;
  - delegation had no depth limit, and a child could send work back up to its parent;
  - it could edit its own agent, or hand an agent `full_access` or permission auto-approval;
  - the MCP check rejected only `type: "stdio"`. A config with a `command` and no type, or
    an update to an existing stdio server, still ran a local command;
  - the tools were only filtered when listed, not checked when called.

## Acceptance criteria

- `argos_session_create { agentId, projectDir?, title?, message?, taskId?, worktree? }`:
  - resolves the provider and model the same way a session move does: ACP agents use
    `providerId: "acp"`; Argos agents use their default model, then the global default;
  - `worktree { baseBranch, branchName?, fromRemote? }` creates a git worktree of
    `projectDir` through the workspace presenter and runs the session in it;
  - `message` starts the first run right away.
- `argos_session_send_message` takes `mode` (`auto` | `queue` | `steer`), an optional
  `commandId` and an optional `taskId`.
  - `commandId` goes through the existing `CommandReceiptStore`, so a repeat returns the
    first result.
  - A crash-interrupted command is recovered from its delivery tag.
- `argos_session_wait { sessionId, timeoutSeconds? }` returns
  `{ outcome, generationStatus, pendingInputs, lastAssistantText, waitedMs }`.
  - `outcome` is `done` | `error` | `needs_user_action` | `timeout` | `aborted` | `not_found`.
  - The wait subscribes to events before its first read, so a turn that ends in between
    is not missed. It also re-checks every 2s.
  - A turn that settles with queued inputs keeps the wait going while the queue drains
    into the next turn.
  - A pending permission prompt or question resolves it as `needs_user_action`.
  - The timeout defaults to 10 minutes and is capped at 30.
  - Stopping the orchestrator's own turn aborts the wait (the tool call's signal).
- `argos_tasks_update` (with validated status `todo` | `in_progress` | `blocked` | `done` |
  `cancelled`) and `argos_task_get`, which returns the task plus its linked sessions with
  their `generationStatus`.
- Delegation links live in `argos_orchestration_session_links`
  (`session_id`, `parent_session_id`, `depth`, `task_id`). They are kept apart from
  `daemon_sessions.parent_session_id`, which hides subagent sessions from the sidebar.
- Safety:
  - send, steer, stop and wait reject the caller's own session and every session up its
    delegation chain;
  - delegation is limited to `MAX_DELEGATION_DEPTH = 3`. A session the orchestrator first
    messages without creating it is linked at the caller's depth + 1;
  - `argos_agents_update` rejects the caller's own agent;
  - create, update and provision reject `permissionMode: "full_access"` and
    `permissionAutoApproval: true`;
  - MCP upsert and provision allow only `type` `http` or `sse` with an http(s) `baseUrl`,
    and no `command`, `args`, `env`, `cwd`, `inheritEnv` or `customNpmRegistry`. Upserting
    over an existing local server is rejected;
  - at call time, `index.ts` checks that the calling session's agent has
    `orchestrationEnabled`;
  - the tools that drive sessions (create, send, steer, stop, wait) refuse calls with no
    calling session, since the depth and self checks key off the caller;
  - a worktree may only branch from a workspace the user registered. Session and
    orchestration project paths do not count, because the orchestrator can write them.
    Creating a worktree registers a workspace, which widens what the workspace routes allow;
  - a `commandId` makes every mode idempotent, steer included;
  - messaging a session that already runs its own delegations moves that whole subtree
    under the caller, and is refused when the subtree would go past the depth limit;
  - the remote-only MCP rule also covers `argos_agent_provision`, and names are trimmed
    before checking for an existing local server.
- `argos_session_get` adds `pendingInputs` and `delegation`.
- `argos_session_messages_list` orders by `created_at, rowid`.

## Out of scope

- A UI for the delegation tree. The links are queryable through `argos_task_get` and
  `argos_session_get`.
- Removing worktrees when a task ends. The user, or the orchestrator through the
  workspace tools, does this.
