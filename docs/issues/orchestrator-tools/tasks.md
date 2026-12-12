# Tasks: orchestrator tools

- [x] 1. Caller-aware `call()` and the delegation links table.
- [x] 2. Self and ancestor rejection, and the depth limit (`orchestratorTools.test.ts`).
- [x] 3. `argos_session_create` with model resolution and worktrees.
- [x] 4. `argos_session_send_message` modes and an idempotent `commandId`.
- [x] 5. `argos_session_wait` (done, error, prompt, queue drain, timeout, abort).
- [x] 6. `argos_tasks_update` and `argos_task_get`, linked to sessions.
- [x] 7. Permission-escalation, remote-only MCP and own-agent checks.
- [x] 8. Call-time `orchestrationEnabled` check in `index.ts`.
- [x] 10. Review fixes: refuse session-driving tools with no calling session; worktrees
      only from known projects.
- [x] 11. Greptile fixes: workspace-only worktrees, idempotent steer, subtree depth on
      adoption, MCP name trimming and provision check.
- [ ] 9. Manual check: ask the orchestrator to create a worktree session for a task, wait
      for it, and mark the task done.
