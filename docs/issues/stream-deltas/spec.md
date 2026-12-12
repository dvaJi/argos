# Stream deltas (orchestrator phase 3b)

## User need

Every streamed token re-sent the whole assistant message to every client
(`chat.stream.updated` is a full snapshot). On one real database (107 assistant messages),
the size of the full message was:

| Measure | Size |
|---|---|
| Median | 19 KB |
| 90th percentile | 265 KB |
| 99th percentile | 5.9 MB |
| Largest | 8 MB |

Blocks can carry base64 images and long tool output, so late in a long turn each token
cost megabytes. That is most of the traffic to mobile over a remote link. A client that
missed events also had no way to catch up except reloading.

## Acceptance criteria

- **Opt-in.** A socket that subscribes to `chat.stream.delta` receives numbered deltas
  instead of `chat.stream.updated` snapshots.
  - Sockets that do not opt in (older mobile builds, `*` subscribers) keep receiving
    snapshots unchanged.
  - The daemon's internal subscribers (push notifier, remote control, orchestration wait)
    keep receiving snapshots.
  - The welcome advertises `features: ["streamDeltas"]`.
- **Delta format** (`chat.stream.delta`): `{ requestId, sessionId, messageId, updatedAt, seq, ops }`.
  - `seq` counts per message from 1.
  - The ops are `reset {blocks}`, `set {index, block}`,
    `append {index, path, text}` (text appended to `content` or `tool_call.response`, for
    example) and `truncate {length}`.
  - Unchanged blocks cost nothing, so a token after a large image costs bytes.
- **Resume.** `chat.stream.resume { messageId, afterSeq }` returns the deltas after
  `afterSeq` from the last 128 kept for that message. When they are no longer all kept, it
  returns one `reset` at a new seq. When the stream is unknown, it returns nothing.
  - A finished stream stays resumable for 30s.
  - Streams that never end (for example a snapshot for an already saved message) are
    dropped after 10 idle minutes. At most 64 streams are kept, so the tracker's memory
    is bounded. A dropped stream that publishes again continues its seq (with a `reset`),
    so clients holding a higher seq do not ignore it.
  - A stream published while no socket wanted deltas is not diffed. The next delta is a
    `reset`.
- **Clients rebuild snapshots, so app code is unchanged:**
  - the client SDK `WebSocketBridge` opts in whenever something listens to
    `chat.stream.updated`, and hands its listeners rebuilt snapshots;
  - mobile's `ArgosConnection` does the same with its own copy (`src/lib/streamDeltas.ts`),
    because the app does not depend on the shared packages;
  - a gap or out-of-order delta triggers one resume. Live deltas, including the one that
    showed the gap, are held until it answers, then replayed;
  - a resume that fails or makes no progress drops what it held instead of retrying at
    once. The next live delta tries again;
  - a reconnect clears the stream state; the next delta resyncs;
  - when a stream ends or the connection resets, a resume still in flight is abandoned, and
    late deltas for a finished message are ignored, so a finished reply never shows as
    streaming again.

## Out of scope / decisions

- **Per-session subscriptions (only the open chat's events) are not added.** Sidebars on
  desktop and mobile use stream and status events from every session for their busy
  indicators.
- **Sequence numbers are per message, kept in memory, and not persisted.** A daemon
  restart starts new turns with new message ids, so there is nothing to continue.
