# Plan: Prepare chat list rows outside binding

## Root cause

`ChatsScreen` stored raw `Conversation` objects in the list. Every refresh in
`useConversations` creates fresh objects, so the `a.data === b.data` comparator marked every
row changed and made NitroUI rebind/re-render each cell. Inside that bound row render,
`ChatRow` ran `projectLabel` (path normalization over the project list), `relativeTime`
(`Date.now` and an uncached `toLocaleDateString`), title trimming and badge/status selection
for every bind.

## Approach

1. Add `lib/time.ts` with `relativeTime(timestamp, now = Date.now())`, a lazily-created
   shared `Intl.DateTimeFormat`, and a bounded per-day cache for locale date strings.
2. Add pure `lib/chatRows.ts`:
   - `buildChatRow` / `buildChatRows` produce immutable row models with precomputed title,
     details, badge, pinned state and agent name. Project/worktree keys are indexed once per
     batch instead of resolving paths per row.
   - `sameChatRow` compares conversation fields plus displayed strings so equivalent
     refreshed objects retain their native version while content changes still update.
3. Update `ChatsScreen` and `ProjectScreen` to build row models in `useMemo` keyed by
   conversations/agents/projects and feed those into `ListDataSource` with `sameChatRow`.
   Row renderers now only render precomputed strings and dispatch callbacks.
4. Move `relativeTime` consumers (`Search`, `Automations`, `Projects`) to `lib/time.ts`.
5. Add `chatRows.test.ts` covering derived text/badges, worktree lookup, fallback labels,
   content equality, and relative-time formatting/cache behavior.

## Affected interfaces

- `ChatRow` now accepts a `ChatRowData` row model instead of a raw conversation plus
  agent/project names. Only mobile screens use it.
- `ListDataSource` row payload for chat rows becomes `ChatRowData`; its comparator is
  `sameChatRow`.
- `relativeTime` gains an optional `now` argument for deterministic tests; default behavior
  is unchanged.

## Test strategy

- Run mobile `bun test src/lib/chatRows.test.ts` plus existing conversations/projects tests.
- Run mobile `bun run typecheck`.
- Run repository `bun run format` and `bun run check` before pushing.
- Device profiling is not available in this worktree; the warning's measured callback is
  addressed by removing its per-row derivation work and unnecessary version churn.
