# Tasks

- [x] 1. `TurnCoordinator` and `KeyedLock`, with unit tests - `apps/daemon/src/host/turnCoordinator.ts`,
  `apps/daemon/test/turnCoordinator.test.ts`. Covers reservation, transitions, stale handles,
  scoped suppression, settle order, release backstop, lock order and the drain deadlock.
- [x] 2. ACP port on the coordinator: settle on every path, steer suppress and detach, cancel,
  per-turn undo snapshot id, `runTurn` release backstop -
  `apps/daemon/src/host/acp-provider-execution.ts`
- [x] 3. Pi port on the coordinator: reservation covers the snapshot start, abandon on a failed
  start, settle, release backstop, `reportStatus` for compaction failures -
  `apps/daemon/src/host/pi-provider-execution.ts`
- [x] 4. Shared coordinator, driver registry with capabilities, per-session lock -
  `apps/daemon/src/index.ts`, `apps/daemon/src/host/providerDrivers.ts`
- [x] 5. Regression tests:
  - `apps/daemon/test/sessionBusy.test.ts`: steer suppression, late settle after detach, release when
    error persistence throws, `sendOrQueue` queuing during a starting turn.
  - `apps/daemon/test/turnRouter.test.ts`: STOP during a starting send runs after it and suppresses
    its drain; a stopped Pi turn does not drain, a normal one does.
  - `apps/daemon/test/providerDrivers.test.ts`.
  - Checked against the code without the fix: the ACP settle ordering, the `runTurn` release
    backstop and the router lock tests all fail without their fix.
- [x] 6. `isTurnBusy` on the composite port. It sees a starting turn, which `getActiveGeneration`
  does not. The retry route and `sendOrQueue` use it.
- [x] 7. Validate: daemon `bun test` (all pass), `bun run format`, `bun run check`
- [x] 8. Review fixes (PR #165):
  - A start that fails after `markRunning` calls `release`, not `abandon`, so a failed
    status write cannot leave the session busy.
  - Retry runs its busy check, transcript rewrite and send under one session lock
    (`turnRouter.sendPrepared`). See `apps/daemon/test/turnStartFailures.test.ts`.
- [x] 9. Second review round (PR #165): retry refuses before rewriting the transcript once
  shutdown has begun. If the new turn still fails to start, `prepareRetry`'s rollback puts
  the deleted rows back, unless the failed turn already wrote its user message. See
  `apps/daemon/test/turnStartFailures.test.ts`.
- [x] 10. Third review round (PR #165): messages sort by timestamp, then insert order
  (`rowid`), in both `listMessages` and the retry delete. A restored retry keeps a user message
  ahead of a reply with the same timestamp, and retry deletes from the row the client saw.
