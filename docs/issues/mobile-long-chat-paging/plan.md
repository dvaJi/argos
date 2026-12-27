# Plan: SQL keyset pagination for message history pages

## Root cause

`BunSessionRepository.listMessagesPage()` called `listMessages(sessionId)`, which runs an
unbounded `SELECT * ... ORDER BY created_at ASC, rowid ASC`, parses every row's content JSON
through `toChatMessageRecord`, filters in JavaScript, and slices the last N rows. Initial
restore and every older page therefore paid the cost of the entire transcript.

## Approach

- Add `idx_daemon_messages_session_created` on `daemon_messages(session_id, created_at)` in
  `ensureTable`, using `CREATE INDEX IF NOT EXISTS` so existing databases pick it up.
- Fetch the newest page directly with `SELECT rowid AS __rowid, * ... WHERE session_id = ?
  ORDER BY created_at DESC, rowid DESC LIMIT limit + 1`, then drop the extra probe row and
  reverse the selected rows to ascending order.
- For a cursor with an existing anchor row, look up its `(created_at, rowid)` by
  `(id, session_id)` and fetch the preceding rows with
  `(created_at, rowid) < (anchor.created_at, anchor.rowid) ORDER BY ... DESC LIMIT limit + 1`.
- If the cursor row no longer exists, clamp `cursor.orderSeq - 1` to the current count and
  fetch via `LIMIT/OFFSET` in ascending order, preserving the old positional semantics.
- Compute the first returned row's `orderSeq` with an indexed `COUNT(*)` of rows up to its
  `(created_at, rowid)` and number the page consecutively from there. This keeps `orderSeq`
  identical to the full transcript ordering without reading message content outside the page.

## Affected interfaces

- Internal query implementation and schema index only. `listMessagesPage` input/output
  contracts, `MessagePageCursor`, and all route/transport shapes are unchanged.

## Test strategy

- Add `apps/daemon/test/messagePaging.test.ts` using an in-memory SQLite database.
- Verify a 237-message session restores the newest 100 with correct orderSeq and pages back
  in 50-message windows to reconstruct the full transcript exactly.
- Verify identical timestamps are ordered by `rowid` across page boundaries.
- Verify a deleted cursor row falls back to the previous positional page result.
- Run the new daemon test, `bun run format`, and `bun run check`.
