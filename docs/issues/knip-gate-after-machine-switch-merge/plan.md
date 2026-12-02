# Plan

## Approach

1. Delete `clearSessionContextForMachineSwitch` and its entry in the `useSessionStore()`
   return object in `packages/ui/src/stores/ui/session.ts`.
2. Drop the matching line from the `#/stores/ui/session` mock factory in
   `packages/ui/src/components/threads/ThreadSidebarList.test.tsx`.

## Affected interfaces

None exported in practice: knip reports no consumer of the function after #126.

## Data flow / compatibility

No runtime change. A machine switch reloads the renderer (#126), which replaces the
in-place session clear this function performed.

## Test strategy

`bun run knip` must report no unused exports; UI vitest (the sidebar list suite) stays
green; lint, `typecheck:web` and `format:check` pass.
