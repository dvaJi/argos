# Plan: orchestrator tools

1. `argosOrchestrationRuntime.ts`:
   - new tool definitions, and new handlers for `argos_tasks_update`, `argos_task_get`,
     `argos_session_create` and `argos_session_wait`;
   - `call(request, { signal })` reads the caller from `request.conversationId`;
   - the `argos_orchestration_session_links` table, with depth and ancestor checks;
   - permission-escalation and remote-only MCP checks.
2. `orchestrationWait.ts`: `waitForSession` (event-driven, with a poll backstop, timeout
   and abort) and `summarizeAssistantBlocks`.
3. `orchestrationSessionActions.ts`:
   - provider and model resolution, and worktree creation (the workspace presenter is
     resolved lazily);
   - `auto`, `queue` and `steer` delivery, using `CommandReceiptStore` with recovery from
     delivery tags;
   - `wait` reads `daemon_sessions`, `daemon_pending_inputs` and the last assistant message.
4. `index.ts`:
   - build the workspace presenter and the receipt store before wiring the actions;
   - check `orchestrationEnabled` at call time, and pass the tool call's abort signal.
5. Tests: `apps/daemon/test/orchestratorTools.test.ts`.
