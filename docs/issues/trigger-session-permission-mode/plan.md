# Trigger session permission mode — plan

- Return `permissionMode` from `resolveAgentModel` (`apps/daemon/src/host/agentModel.ts`), read from the agent's
  config; `default` when the agent does not say `full_access`.
- Pass it to `sessionRepository.create` in `TriggerRuns.openSession` (`apps/daemon/src/host/triggerRuns.ts`):
  `outside` stays `default`, owner runs inherit the agent's mode.

Tests: `bun run format` and `bun run check` (typecheck + guards), then on the mini PC verify that a new trigger
session row stores `permission_mode=full_access` and a PR-comment run completes without a pending permission.
