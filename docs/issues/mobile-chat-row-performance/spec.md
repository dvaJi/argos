# Mobile: Keep chat list rows inside the 120 Hz frame budget

## User need

Opening or refreshing the Chats list on a 120 Hz phone should not spend the whole frame budget
recomputing row content while NitroUI binds a row. Rows should bind like simple
title/subtitle rows, without debug performance warnings or dropped frames while scrolling.

## Acceptance criteria

- Displayed row text (trimmed title, agent/project/time details), badge, pinned state and
  resolved agent/project names are derived once per chat/project/agent change, before the
  native `List` binds a cell, instead of inside the row renderer.
- The chat list data source compares actual row content rather than object identity, so a
  refresh that returns equivalent `Conversation` objects keeps each row's version and does
  not rebind unchanged rows.
- Project label resolution does not normalize and search every project path separately for
  each row on each refresh; the project and worktree index is built once per batch.
- Repeated relative-time formatting caches locale date strings per calendar day and reuses
  one date formatter, keeping the existing `now`, `Nm`, `Nh`, `Nd`, locale-date format.
- The project screen's chat list uses the same prepared rows, and existing chat row
  navigation/actions behavior is preserved.
- Unit tests cover row preparation, content equality, project/worktree labels and relative
  time formatting. Mobile typecheck and repository format/check pass.

## Constraints

- Keep the change in the mobile app; do not change server routes or desktop behavior.
- Keep chat list data helpers free of native imports so `bun test` runs them directly.
- Preserve the NitroUI `ListDataSource` contract: item data is immutable and content
  comparisons determine whether a retained row updates.

## Non-goals

- Changing NitroUI's `List` binding implementation or filing an upstream issue.
- Redesigning the chat row layout or adding features.
- Changing search result row behavior beyond sharing the cached relative-time helper.

## Open questions

None.
