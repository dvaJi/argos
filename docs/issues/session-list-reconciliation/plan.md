# Session list reconciliation — plan

- Add `reconcileSessions()` in `packages/ui/src/stores/ui/session.ts`: fetch the newest lightweight page, merge it via
  the existing archived-aware merge, preserve loaded pagination when the first page was already loaded, and dedupe
  concurrent calls. Do not resync the selected agent because the active session did not change.
- Add `startSessionReconciliation()` in `packages/ui/src/lib/sessionReconciliation.ts` to wire reconnect refetch and the
  30 s visible-window poll; `_main.tsx` keeps existing `retryHydrateStores()` on reconnect and adds `fetchSessions()`.
- Reconcile in `handleWindowFocused` alongside the existing thread-sidebar flag reload.
- Keep daemon push unchanged; this is the client-side reconciliation fallback. Do not reset pagination on poll/focus.

Tests: Vitest coverage for merge/pagination/dedupe/failure behavior and reconnect/visible-poll wiring.
