# Orchestrator turn correctness (phase 1)

## User need

The daemon's turn engine (Pi and ACP provider ports) and the `argos_*` orchestrator tools
misbehave on common paths:

- Sending to a busy Pi session wrote the user and assistant rows *before* the busy check,
  so the send failed but left an orphan user message and an empty assistant message.
- ACP had no single-flight guard: a second send overwrote `activeTurns` while the first
  turn kept streaming. "generating" was also persisted and published twice per send.
- An ACP permission or elicitation prompt was published as a snapshot that held only the
  action block. Clients replace a message's blocks with each snapshot, so the streamed
  text vanished. The prompt was never persisted (lost on reload or for a second client),
  dropped out of the next streamed snapshot, and always said "OpenCode" whatever the agent.
- ACP persisted assistant output only when the turn ended, so a daemon crash lost it.
- Shutdown left ACP agent processes and MCP servers running.
- `argos_sessions_list` / `argos_session_get` reported the `status` column (the UI's
  selected-session marker) as if it were the run state.
- Orchestrator sends, scheduled-task sends to an existing session, and retries failed or
  misbehaved when the target session was busy. Trigger events queued while busy lost
  their `untrusted` provenance.

## Goal

Fix these bugs without changing the engine's architecture. The later phases (turn
coordinator, sequenced streaming, durable effects) build on these fixes.

## Acceptance criteria

1. Pi and ACP `sendMessage` throw `SessionBusyError` (code `SESSION_BUSY`) for a busy or
   starting session before writing any message rows. Concurrent sends cannot both start.
2. ACP steer still works when the interrupted turn takes more than 4s to settle.
3. ACP publishes "generating" once per send.
4. ACP permission and elicitation prompts are appended to the turn's blocks, published
   with the streamed content, persisted right away, and marked `granted`/`denied`/`success`
   once answered or cancelled. The permission text uses the agent's display name.
5. ACP persists partial blocks at most once per second while streaming, and never
   overwrites the finalized message.
6. Shutdown disposes the ACP process manager and stops all MCP servers.
7. The orchestrator session tools return `generationStatus` and `selected`, not `status`.
8. Orchestrator sends, scheduled sends to an existing session, and trigger events start a
   turn when the session is idle and queue the input when it is busy (`sendOrQueue`).
   Queued inputs keep their provenance. `sessions.retryMessage` refuses a busy session
   before it rewrites the transcript.

## Constraints

- No schema migrations and no contract changes for clients.
- Keep the existing pending-input queue and its drain-on-settle as the queueing mechanism.

## Non-goals

- Per-session locks, a turn state machine, command receipts, sequenced/delta streaming,
  durable effects, restart recovery (later phases).
- New orchestrator tools (create session, wait, task updates).

## Open questions

None.
