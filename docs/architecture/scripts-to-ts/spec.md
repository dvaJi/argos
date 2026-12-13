# Scripts to TypeScript (bun-run)

## Problem

The repo's automation lives in 35 `.mjs`/`.js` scripts (`scripts/`, `apps/daemon/build.mjs`,
`apps/desktop/build/generate-version-files.mjs`, `packages/ui/scripts/storybook-*.mjs`)
that Bun executes with no type checking anywhere: `bun run check` typechecks only
workspace packages, so guard and release scripts drift silently. Several invocations
still go through `node` (`apps/daemon` build, `packages/ui` storybook tooling) even
though the repo is Bun-first.

## Goal

Convert the bun-run scripts to TypeScript (`.ts`), keep behavior and CLI contracts
identical, adopt the repo's Bun file-I/O conventions where the `bun-file-io` skill
requires them, make sure the scripts actually typecheck in CI, and replace `node`
invocations with `bun` where the target runs correctly under Bun.

## Acceptance criteria

- Every bun-run script listed above is `.ts`; electron-builder hooks
  (`scripts/afterPack.js`, `scripts/notarize.js`) stay `.js` (Node-runtime, loaded by
  electron-builder) per the documented `bun-file-io` exceptions.
- All references updated: root/daemon/ui `package.json`, `knip.json`, the desktop
  vitest import of `sign-cua-helper`, cross-script spawns, usage strings inside the
  scripts, and doc mentions (`docs/README.md`, `docs/guides/*`, `.agents/skills/*`).
- `scripts/tsconfig.json` exists and is typechecked: `typecheck:scripts` runs in root
  `check` and in prcheck. Scripts use bun + node types.
- Playwright e2e invocations keep `node` (Playwright officially supports Node only).
- Guards behave identically: `bun run lint`, `lint:agent-docs`, `lint:repo-hygiene`,
  `lint:daemon-tests`, `lint:sdd --base`, `knip`, `architecture:baseline` all pass.
- `bun run format` and `bun run check` pass.

## Constraints

- `bun-file-io` rules: plain file reads/writes in bun-run scripts use
  `Bun.file()`/`Bun.write()`; directory ops stay on `node:fs`; no new sync
  read/write without a `bun-file-io-exception:` comment. `scripts/sign-cua-helper.ts`
  stays Node-compatible (imported by desktop vitest).
- No behavior changes: same args, output, exit codes.
- Vendor/runtime resources (`apps/desktop/resources/**`) are out of scope.

## Non-goals

- Strict typing for scripts (tsconfig is no-strict; tighten later), converting the
  `release-fast-forward.sh` helper, reworking playwright to Bun, changing what any
  guard checks.

## Open questions

None.
