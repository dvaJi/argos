# Plan: restart recovery

1. `TurnCoordinator.beginShutdown()`: `begin` throws `DaemonShuttingDownError`, and `settle`
   skips the drain. Set first in the graceful-shutdown callback and in `close()`.
2. Delivery tags: `SendMessageInput.delivery { pendingInputId, commandId }`, saved on the
   user message's metadata by the Pi send and steer and the ACP turn (`deliveryTags.ts`).
3. `BunSessionRepository`:
   - `consumePendingInput` claims, delivers with the tag, then deletes; on failure it
     deletes if the tagged message exists, otherwise restores the row to the front of the lane;
   - `reconcileClaimedInputs`, `findUserMessageByTag`, `findAssistantMessageAfter`,
     `findPendingInputByCommandId`, `listSessionsWithPendingInputs`;
   - `resequenceQueue` ignores claimed rows; `parsePayload` goes through `normalizeInput`;
   - `recoverInterruptedTurns` covers `blocked` and clears `needsUserAction` on recovered prompts.
4. `bootRecovery.ts`: `recoverAtBoot` (reconcile, then recover turns) and
   `drainQueuedAtBoot` (skips interrupted sessions), wired in `index.ts`.
5. `CommandReceiptStore`: pending sentinel before `execute`, result after, delete on
   failure; a `recover` callback for pending receipts with nothing in flight. The
   dispatcher tags both routes' sends and recovers from the tags.
6. `lifecycle.watchParentControl` (daemon), plus the desktop sidecar's stdin pipe, env flag
   and graceful stop.
7. `orphanSweep.ts`: process record, heartbeat, boot sweep (PowerShell CIM on Windows,
   `ps` elsewhere), removed on clean shutdown.
8. Mobile `chatModel`: an action block with `error` status maps to `expired`.
