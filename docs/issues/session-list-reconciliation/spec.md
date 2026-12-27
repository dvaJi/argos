# Session list reconciliation

## User need

Sessions created outside the desktop window (trigger runs, scheduled tasks, mobile/remote control) did not appear in the
sidebar until the user visited Settings and came back, because the list only updated from a `sessions.updated`
websocket event and a mount-time fetch. Any event emitted while the renderer socket was down, reconnecting, or
backgrounded was lost, and nothing reconciled the list afterward.

## Acceptance criteria

- Returning to the window reconciles the session list from the daemon, so externally created sessions appear without
  navigating away.
- Reconnecting the daemon bridge refetches the session list alongside store rehydration, recovering creations missed
  while disconnected.
- A visible window runs a lightweight `sessions.listLightweight` reconciliation every 30 seconds as a fallback for
  events lost without a disconnect.
- Background reconciliation merges new/updated sessions into the loaded list without resetting pagination, showing the
  loading skeleton, clearing the list on failure, or overwriting the user's selected agent.
