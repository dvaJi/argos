# Plan

## Approach

1. Add `apps/daemon/src/host/turnCoordinator.ts`. It has two parts.

   **`KeyedLock`:** a promise chain per session that removes itself when idle.

   **`TurnCoordinator`:** built from `{ sessionRepository: { setSessionStatus?, isActiveSession? }, eventPublisher }`. It keeps
   `turns: Map<sessionId, TurnRecord { handle, state, suppressDrain }>`. Its methods:
   - `begin`, `abandon`
   - `markRunning`: persists and publishes `generating`
   - `release(handle)`: an idempotent backstop called from each port's `finally`
   - `suppressDrain(sessionId)`: acts on the current turn
   - `detach(handle)`: drops a turn without settling it
   - `settle(handle, { ok, reason })`
   - `isBusy`, `isCurrent`, `current`, `state`
   - `setSettledHandler`, `reportStatus` (a status write outside the lifecycle: Pi's compaction failure)
   - `withSessionLock`
2. Pi port:
   - It takes an optional coordinator, or builds its own.
   - `sendMessage`:
     - `begin` replaces `startingTurns`;
     - `abandon` runs when the start fails before running;
     - `markRunning` replaces `markGenerating`;
     - the settle path calls `settle(handle, …)`.
   - The background settle task holds the handle; `markError` (compaction failure) uses `reportStatus`.
   - `cancelGeneration` calls `suppressDrain`.
   - `setTurnSettledHandler` delegates to the coordinator.
3. ACP port:
   - The same `begin`/`abandon`/`markRunning` changes.
   - `runTurn` gets the handle, clears its local `activeTurns` entry, then calls `settle` on
     success and on both error paths (auth-required keeps its reason).
   - Steer calls `suppressDrain` before interrupting, and `detach`es the old handle when it
     times out.
   - Cancel calls `suppressDrain`.
   - The turn's user message id moves into `AcpTurnState`, so a late settle closes its own undo
     snapshot.
   - `runTurn` keeps its positional signature, so existing tests still work. A direct call
     without a reservation adopts or creates one.
4. `index.ts`:
   - Build one shared coordinator and pass it to both ports.
   - The settled handler is set once, on the coordinator.
   - The driver registry `{ acp, pi }` has `driverFor(sessionId)` and `capabilities`.
   - Send, steer, cancel and respond run under `withSessionLock`.
   - `compactSession` uses `capabilities.compact`.

## Affected interfaces

- New: `TurnCoordinator`, `TurnHandle`, `KeyedLock`.
- Pi and ACP constructors gain an optional trailing `turnCoordinator` argument.
- No route, event or contract changes.

## Data flow / compatibility

- The status values and their order are unchanged:
  - `generating` is written before the provider starts;
  - `done`/`idle`/`error` are written on settle, before the drain.
- A late settle from a detached or replaced turn is now ignored. Before, it overwrote the status
  and could drain.
- STOP during a starting send now waits for the lock and then cancels the started turn. The cost
  is that STOP also waits behind a slow worker spawn or undo-snapshot start. Phase 4 moves the
  snapshot to the background.
- The settled handler must stay fire-and-forget. ACP steer holds the lock while waiting on the
  settling turn, so a handler that awaited a locked send would deadlock. There is a test for this.

## Test strategy

- `apps/daemon/test/turnCoordinator.test.ts` covers:
  - reservation and busy rejection;
  - the transition table;
  - a stale handle not writing status or draining;
  - suppression scoped to its turn;
  - settle ordering (status, then removal, then handler);
  - lock serialization.
- Port tests:
  - ACP: a steer-detached turn settling late leaves the status alone.
  - Pi: a cancelled turn doesn't drain.
- All daemon tests, `bun run format`, `bun run check`.
