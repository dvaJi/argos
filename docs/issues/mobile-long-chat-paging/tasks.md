# Tasks: SQL keyset pagination for long chat history

- [x] 1. Add the `(session_id, created_at)` index to `daemon_messages`.
- [x] 2. Replace load-all-and-slice in `listMessagesPage` with bounded keyset queries and
      positional fallback for deleted cursor rows.
- [x] 3. Preserve ascending page order, orderSeq numbering, nextCursor, and hasMore behavior.
- [x] 4. Add daemon tests for full-history paging, timestamp ties, and deleted cursors.
- [x] 5. Run `bun run format`, `bun run check`, and the new daemon test.
