# Plan: pending-input queue sync

1. Daemon (`BunSessionRepository.consumePendingInput`): keep the claim-time event, and
   publish `sessions.pendingInputs.changed` again after `deletePendingRow` on successful
   delivery. A test captures the event row state to prove the second event fires after
   the row is gone.
2. Mobile (`useChatExtras`): give queue loads their own request-version guard (helper in
   `pendingInputs.ts`). Direct `pendingInputs.changed` pushes, optimistic removals, session
   changes and unmount invalidate older queue responses without discarding mode/plan/undo
   results. Subscribe to connection status and reload when back online.
3. Desktop (`pendingInput.ts`): add a module-level load generation checked by every
   `loadPendingInputs` completion/error/finally path and bumped by `clear()`. Add
   module-scope listeners for `chat.stream.completed`, `chat.stream.failed`, and runtime
   connection recovery that call the same guarded load for the open session.
4. Tests: daemon sync-event test; desktop store tests for out-of-order loads, clear/session
   race, and all reconcile triggers; mobile unit test for the request-version guard.
