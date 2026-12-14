# Restricted read scope — plan

- Add `apps/daemon/src/host/restrictedReads.ts`. It resolves the path with Pi's own `path-utils`, follows links with
  `realpath`, and compares the result with the allowed folders. A path that cannot be checked is refused.
- Call it from the worker's `tool_call` hook for restricted runs, after `decideToolCall`.
- Take the skill folders from the resource loader. A skill that is a single file allows only that file.
- Pi's path helpers are not part of its public exports, so they are imported by path, as the worker already does for
  `config.js`. A Pi update that moves them fails the typecheck and build.

Tests: `restrictedReads.test.ts` covers path forms, links and skills, and runs a real worker against a fake model to
show that a file outside the project never reaches it.
