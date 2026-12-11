# Tasks

- [x] 1. `SessionBusyError` + `sendOrQueue` - `apps/daemon/src/host/sessionBusy.ts`
- [x] 2. Pi busy check before row writes, with a start reservation -
  `apps/daemon/src/host/pi-provider-execution.ts`
- [x] 3. ACP single-flight guard, drop the duplicate "generating" publish, steer detach -
  `apps/daemon/src/host/acp-provider-execution.ts`
- [x] 4. ACP turn state: merged and persisted action blocks, agent display name, settle on
  answer or cancel, 1s partial persistence - same file
- [x] 5. Shutdown disposes ACP processes and stops MCP servers - `apps/daemon/src/index.ts`,
  `apps/daemon/src/host/daemonMcpRuntime.ts`, `packages/mcp-runtime/src/runtime/serverManager.ts`
- [x] 6. Orchestrator `generationStatus`/`selected`, queue-aware send -
  `apps/daemon/src/host/argosOrchestrationRuntime.ts`, `apps/daemon/src/index.ts`
- [x] 7. Scheduled and trigger sends via `sendOrQueue`, provenance kept on queued inputs, retry
  busy guard - `daemonScheduledTasks.ts`, `daemonTriggerRuntime.ts`,
  `bun-session-repository.ts`, `dispatch/daemonDispatcher.ts`
- [x] 8. Tests - `apps/daemon/test/sessionBusy.test.ts`,
  `apps/daemon/test/argosOrchestrationRuntime.test.ts`
- [x] 9. Settle/drain ordering: ACP unregisters the turn before the settle hook, so the drain
  does not hit the busy guard. Steer suppresses the interrupted turn's drain. `sendOrQueue`
  re-runs the drain after queuing. `close()` also disposes ACP/MCP. Tests are in
  `sessionBusy.test.ts`; the ordering test fails without the fix.
- [x] 10. `sessions.queuePendingInput` re-runs the drain after queuing. Clients (mobile) choose
  "queue" from a delayed view of the turn and could queue onto an idle session, where nothing
  sent the item. Test: `apps/daemon/test/daemonQueuePendingInputDrain.test.ts`.
- [x] 11. Mobile sent to busy sessions. Its `busy` flag ignored `sessions.status.changed`, so it
  showed "send" while a queued turn was starting. Those sends failed with "already has an active
  turn" and were lost. Fixes:
  - Mobile `busy` now follows the daemon's session status (generating/blocked), resynced on
    restore, the same as the desktop. Files: `apps/mobile/src/lib/useArgosChat.ts`,
    `chatModel.ts` (`isRunningStatus`).
  - Safety net: `chat.sendMessage` queues instead of failing when the session is busy, and
    returns `queued: true` (an optional contract field). Mobile then drops the optimistic bubble.
- [x] 12. Validate: daemon `bun test` (all pass), `bun run format`, `bun run check`.
