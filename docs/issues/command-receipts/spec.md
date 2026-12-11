# Command receipts (orchestrator phase 3a)

## User need

A send whose response is lost (the request times out, or the network drops) may still have
reached the daemon and started a turn. The client cannot tell. Today mobile shows the error
and the user sends again, which starts a second turn with the same message. An automatic
retry would do the same.

## Goal

Make turn-affecting sends idempotent. The client tags a send with a `commandId` and, after
a transport failure, retries with the same id. The daemon answers the retry with the first
result instead of running it again.

## Acceptance criteria

- `chat.sendMessage` and `sessions.queuePendingInput` accept an optional `commandId`.
  Without it they behave exactly as before.
- A repeat with the same `commandId` returns the stored result and does not call the
  provider port or the repository again. That holds for a `started` result and a `queued` one.
- Concurrent duplicates (the retry arrives while the first is still running) share one
  execution.
- A failed command stores no receipt, so its retry runs fresh.
- A `commandId` reused for another session or route is rejected (`COMMAND_ID_CONFLICT`).
- Receipts older than 7 days are pruned at daemon start.
- The daemon advertises `features: ["commandReceipts"]` in the WebSocket welcome.
- Mobile tags both sends with a command id. It retries automatically (up to 5 attempts) only on transport errors (`request_timeout`, `endpoint_unreachable`), and
  only when the daemon advertises `commandReceipts`. The waits (2s, 5s, 10s, 20s) cover a
  network blip of about half a minute, since an unreachable server fails at once. Against an older daemon, which drops
  the unknown field, mobile never retries, so no duplicate turn can start.

## Out of scope

- Steer, stop, retry and `respondToolInteraction`: no client retries them, and
  `respondToolInteraction` is already idempotent.
- Desktop: unchanged in this phase; the client SDK does not send `commandId` yet.
- (Fixed in docs/issues/restart-recovery.) A crash between writing the message rows and
  writing the receipt no longer duplicates. The receipt is written as pending first, and the
  send carries its command id into the user message or the queued input. A retry that finds
  a pending receipt from a dead daemon returns the result recovered from that tag, and runs
  the command only if no tag exists.

## Deferred: sequenced delta streaming (phase 3b)

Per-session sequence numbers, delta events and cursor replay are deferred. Snapshots
already repair themselves (each one carries every block), and mobile reloads the chat after
a reconnect, so replay adds little today. The real cost of snapshots is bytes per turn
(the payload grows with the reply), so measure `chat.stream.updated` bytes for a long ACP
reply before building it. When it is built, deltas go on a new event name
(`chat.stream.delta`) so old clients, which subscribe by name, never see them.
