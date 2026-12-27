# Pending-input queue sync

## User need

A message queued while a turn is running is delivered once the turn settles, but the
desktop queue lane and mobile queued panel can keep showing that entry as still queued
after it was sent. The delivery is correct; the clients are reading stale queue state.

## Acceptance criteria

- **Late correction from the daemon.** After a pending input is claimed and delivered,
  the daemon publishes `sessions.pendingInputs.changed` again once the row is deleted, so
  clients that missed or raced the claim-time event still clear it.
- **Mobile ordering.** A direct `sessions.pendingInputs.changed` push (or a reconnect /
  turn-end reload) invalidates any older in-flight `sessions.listPendingInputs` response,
  so a stale pre-claim list cannot resurrect a queued row.
- **Mobile reconciliation.** The queue reloads on turn completion/failure and when the
  live connection returns online.
- **Desktop ordering.** Only the newest `loadPendingInputs` request, and only one for the
  current session, may apply its result; `clear()` invalidates in-flight loads. An older
  response cannot overwrite a newer result.
- **Desktop reconciliation.** The lane reloads for the open session on turn
  completion/failure and on daemon reconnect, in addition to `pendingInputs.changed` and
  the session-switch load.

## Out of scope

- No change to queue drain order, claim/deliver/delete semantics, or delivery count.
