# Tasks: pending-input queue sync

- [x] Emit `sessions.pendingInputs.changed` after successful post-delivery delete in
      `BunSessionRepository.consumePendingInput`.
- [x] Add daemon test covering claim-time and post-delete events
      (`apps/daemon/test/pendingInputSync.test.ts`).
- [x] Guard mobile queue loads with a request version; invalidate on direct events,
      optimistic removal, session change and reconnect.
- [x] Reload mobile queue on reconnect (`client.onStatus("online")`).
- [x] Add mobile guard test (`apps/mobile/src/lib/batchA.test.ts`).
- [x] Guard desktop `loadPendingInputs` with a generation bumped by every load and
      `clear()`.
- [x] Reconcile desktop lane on stream completion/failure and runtime reconnect.
- [x] Add desktop store tests for ordering and reconcile triggers
      (`packages/ui/src/stores/ui/pendingInput.test.ts`).
