# Plan: command receipts

1. `apps/daemon/src/host/commandReceipts.ts`: `CommandReceiptStore`.
   - In-memory map from `commandId` to the in-flight promise, so a concurrent duplicate
     awaits the same execution.
   - Table `daemon_command_receipts(command_id PK, session_id, route, result_json, created_at)`
     for completed results. It is created with the core tables (`CREATE TABLE IF NOT EXISTS`),
     so it needs no schema-version bump.
   - The result is stored only after `execute` resolves. Session or route mismatch throws
     `CommandIdConflictError`. `prune()` deletes receipts older than the TTL.
2. Contracts: `CommandIdSchema` (8–128 chars) in `shared-contracts/common.ts`; optional
   `commandId` on the `chat.sendMessage` and `sessions.queuePendingInput` inputs. The
   schemas are not strict, so older daemons ignore the field.
3. Dispatcher: a trailing optional `commandReceipts` parameter and a
   `withCommandReceipt(commandId, sessionId, route, execute)` helper wrapping both routes.
   Wrapping at the route level keeps the ports unaware of receipts.
4. `index.ts`: build the store on the daemon DB, prune at start, pass it to the dispatcher,
   and advertise `features: ["commandReceipts"]` in the welcome message.
5. Mobile:
   - `ConnectionInfo.features` from the welcome message.
   - `lib/commands.ts`: `newCommandId`, `shouldRetryCommand` (pure), `routeCommand`.
   - `useArgosChat` send and `pendingInputs.queueMessage` go through `routeCommand`.
