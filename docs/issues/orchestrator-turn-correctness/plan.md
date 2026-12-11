# Plan

## Approach

1. New `apps/daemon/src/host/sessionBusy.ts`:
   - `SessionBusyError` and `isSessionBusyError`.
   - `sendOrQueue(deps, sessionId, input)`. It queues when `getActiveGeneration` reports
     a turn. Otherwise it sends, and falls back to the queue on `SessionBusyError`.
2. Pi `sendMessage` reserves the session in a synchronous `startingTurns` set, then checks
   `worker.turn`. Both happen before `getWorker` and `addMessage`. The reservation is
   released in `finally`.
3. ACP `sendMessage` gets the same reservation (`activeTurns` plus `startingTurns`), with
   the body moved to `startTurn`. The second "generating" publish is removed. Steer detaches
   an aborted turn that is still registered after the 4s interrupt wait. The old turn's
   cleanup is guarded by `runId`.
4. ACP per-turn `AcpTurnState`, keyed by assistant message id. It holds the blocks, the
   agent name and a persist throttle.
   - `runTurn` streams into it through `publishTurnSnapshot`, which mirrors Pi's 1s throttle.
   - `runTurn` releases it before the final or error write.
   - `addActionBlock` and `settleActionBlock` handle the permission, form-elicitation and
     URL-elicitation prompts. They wrap each pending resolver so that every resolution path
     (respond, cancel, interrupt) updates the block.
5. Shutdown:
   - `AcpProviderExecutionPort.dispose()` calls `processManager.shutdown()`.
   - `ServerManager.stopAllServers()` is exposed through `DaemonMcpRuntime`.
   - Both are called from the `index.ts` shutdown hook after Pi disposal.
6. Orchestrator:
   - Session queries select `generation_status AS generationStatus` and
     `(status = 'active') AS selected`.
   - `send` goes through `sendOrQueue` with `delegation` provenance.
   - Scheduled `sendToExistingSession` and the trigger runtime use `sendOrQueue`.
   - The pending-input `normalizeInput` keeps `provenance`.
   - The retry route checks `getActiveGeneration` first.

## Affected interfaces

- Provider `sendMessage` rejects with `SessionBusyError`, not a generic `Error`, and only
  before writing rows.
- `argos_session_send_message` returns `{ mode: "started", requestId, messageId }` or
  `{ mode: "queued", pendingInputId }`.
- `argos_sessions_list` / `argos_session_get` rows: `status` is replaced by `generationStatus`
  and `selected`.
- `DaemonMcpRuntime.stopAllServers()` and `ServerManager.stopAllServers()` are new.
  `AcpProviderExecutionPort.dispose()` is new.

## Data flow / compatibility

- `chat.stream.updated` keeps the snapshot shape. ACP snapshots now always carry the
  full block list.
- Partial ACP writes use `updateAssistantContent`, the same as Pi. Recovery of interrupted
  turns is unchanged.

## Test strategy

- `apps/daemon/test/sessionBusy.test.ts` covers:
  - Pi and ACP busy rejection with no rows written;
  - the ACP concurrent-start race;
  - `sendOrQueue` branches;
  - the ACP permission prompt keeping streamed blocks, persisting, naming the agent and
    settling on answer or cancel.
- `apps/daemon/test/argosOrchestrationRuntime.test.ts` covers `generationStatus`/`selected`
  and the send result passthrough.
- Full daemon `bun test`, `bun run format`, `bun run check`.
