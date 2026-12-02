# PR #125 review fixes

## User need

PR #125 (ship daemon web UI, installer tags, workspace deps + dead-code sweep) received
four Greptile findings and has a red `build-check`. The dead-code sweep removed two
module-scope event subscriptions whose return values were unused but whose side effects
kept the session sidebar and the pending-input queue live, published a standalone web
archive whose root page is the Electron entry, and left the model pickers reading provider
state without subscribing to it. CI also fails on a timing-dependent snapshot test.

## Goal

- Session lists keep updating from other windows and status changes keep rendering.
- The pending-input queue refreshes when the daemon consumes an input.
- The standalone `argos-web.tar.gz` serves the browser bootstrap at `/`.
- Model pickers re-render on provider rename, reorder and enable changes.
- `TurnSnapshotService.state()` reports the newest turn even when two turns begin in the
  same millisecond.

## Acceptance criteria

1. `packages/ui/src/stores/ui/session.ts` subscribes to `sessions.updated` and
   `sessions.statusChanged` again (`sessionIpc.ts` restored), without re-introducing the
   unused cleanup function that made knip flag it.
2. `packages/ui/src/stores/ui/pendingInput.ts` subscribes to
   `sessions.pendingInputsChanged` again and reloads the current session's queue.
3. The release workflow stages `argos-web.tar.gz` with `packages/ui/dist/web/index.html`
   as the archive root `index.html`; the step fails if that file is missing or the staged
   root is not the browser entry.
4. `ModelSelect` and `ModelChooser` subscribe to `providers`, `providerOrder` and
   `providerTimestamps` and derive the sorted list from those subscribed values.
5. `latest()` in `turnSnapshotService.ts` breaks `created_at` ties with `rowid DESC`, and
   a deterministic test covers the tie.
6. `bun run format`, `bun run lint`, `bun run knip`, `bun run typecheck`, the UI vitest
   suite and the daemon `bun test` suite pass.

## Constraints

- Keep the desktop shell behaviour unchanged: the shell launches the daemon with
  `--web --web-root resources/web` (the full `packages/ui/dist`) and loads the Electron
  entry at `/`, so the daemon's root-page resolution must not change.
- No route, contract, or schema changes.
- Side-effect subscriptions must stay invisible to knip and `noUnusedLocals`.

## Non-goals

- Making `argos-daemon --web` serve the browser entry from a raw `packages/ui/dist` in
  local development (pre-existing; the desktop layout is the documented `--web-root`).
- Extending the remote-machine smoke script to exercise `--web`.
- Trimming desktop-only renderer entries (`settings/`, `floating/`, ...) from the archive.

## Review triage

| Finding | Verdict | Action |
| --- | --- | --- |
| P1 Session lists stop updating | Valid: `sessionIpc.ts` was the only `sessions.updated`/`onStatusChanged` subscriber | Restore |
| P1 Sent messages stay queued | Valid: `pendingInput.ts` was the only `onPendingInputsChanged` subscriber | Restore |
| P1 Web URL loads desktop page | Valid: daemon serves `<web-root>/index.html` at `/` and for SPA fallbacks | Fix archive root |
| P2 Model pickers keep old providers | Valid, minor: `getSortedProviders()` only reads the store | Subscribe to the values used |
| CodeRabbit | No review posted (auto-review skipped for the repo size) | None |
| React Doctor | No new issues | None |

## Open questions

None.
