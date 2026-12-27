# Mobile: Page long chat history with SQL keyset pagination

## User need

Opening a long chat on mobile and loading earlier messages must not get slower as the
session's full transcript grows. The daemon should return only the requested restore or
history window from SQLite instead of loading and deserializing every message first.

## Acceptance criteria

- `BunSessionRepository.listMessagesPage` returns the newest restore window with a bounded
  SQL query (`ORDER BY created_at DESC, rowid DESC LIMIT ...`), without calling
  `listMessages()` or parsing unselected message content.
- Older pages use a keyset cursor on `(created_at, rowid)` with a bounded `LIMIT`, returning
  messages in the same ascending order and with the same `orderSeq` values and
  `nextCursor`/`hasMore` semantics as before.
- Timestamp ties remain ordered by SQLite `rowid`, matching the established
  `ORDER BY created_at ASC, rowid ASC` transcript order.
- A cursor whose row was deleted between pages falls back to the previous positional
  cursor behavior rather than failing or repeating/skipping unrelated rows.
- A composite index on `daemon_messages(session_id, created_at)` supports both the page
  query and the bounded position lookup on existing databases via `CREATE INDEX IF NOT
  EXISTS`.
- Daemon tests cover long-history paging through every page, timestamp ties, and a deleted
  cursor row.

## Constraints

- Keep the existing mobile/desktop route contracts and cursor shape unchanged.
- Preserve all message fields returned by `ChatMessageRecord`, including current
  `orderSeq` positions.

## Non-goals

- Adding a persistent on-device mobile message cache.
- Changing the mobile client's restore cadence or adding new delta-fetch routes.
- Changing the full-history `listMessages()` method or transcript ordering.
