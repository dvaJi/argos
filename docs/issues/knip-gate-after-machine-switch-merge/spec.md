# knip gate red after merging #125 and #126

## User need

Merging #126 (machine switching) after #125 (knip as a PR gate) left `master` failing
`bun run knip`: #126 made a machine switch reload the page and dropped the only call to
`clearSessionContextForMachineSwitch`, but #126's branch never ran knip. Every new PR
against `master`, including the v0.9.0 release PR, goes red until it is removed.

## Goal

- `bun run knip` passes on `master` again.

## Acceptance criteria

1. `clearSessionContextForMachineSwitch` is removed from `packages/ui/src/stores/ui/session.ts`
   (definition and the `useSessionStore()` entry) and from the stale mock in
   `ThreadSidebarList.test.tsx`.
2. `bun run knip`, `bun run lint`, `bun run typecheck:web`, `bun run format:check` and the
   UI vitest suite pass.

## Constraints

- Removal only; no behaviour change (a machine switch reloads, so the in-place clear is
  superseded).
- Lands on `master` as its own commit, before the release metadata commit.

## Non-goals

- Revisit how #126 switched machines.

## Open questions

None.
