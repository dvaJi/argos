# Tasks

- [x] 1. Remove `clearSessionContextForMachineSwitch` (definition + `useSessionStore()`
  entry) - `packages/ui/src/stores/ui/session.ts`
- [x] 2. Drop the stale mock line - `ThreadSidebarList.test.tsx`
- [x] 3. Validate: knip, lint, typecheck:web, UI vitest, format
  `bun run knip` exit 0 (no findings); `typecheck:web` clean; UI vitest 113 passed
  (21 files); `bun run lint` and `format:check` clean.
