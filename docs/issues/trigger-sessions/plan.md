# Trigger sessions — plan

- Move the orchestrator's model lookup to `apps/daemon/src/host/agentModel.ts` and use it from both callers.
- Add `projectDir` and `worktreeBase` to the trigger types, route contract, and `argos_triggers` (nullable columns).
  Omitting a field on update keeps its value; null or blank clears it. A bound session clears both.
- Create worktrees through `DaemonWorkspacePresenter.createGitWorktree` with `fromRemote`, one at a time, because
  parallel fetches in one repository fail on ref locks.
- Refuse restricted sessions in `AcpProviderExecutionPort.sendMessage`, before any message is stored. The trigger
  runtime checks first, so a bound ACP session is not marked restricted.
- Settings: project folder, worktree branch, and a warning that blocks saving an ACP agent with `outside` trust.

Tests: `triggerRuntime.test.ts` and `sessionBusy.test.ts` (Bun).
