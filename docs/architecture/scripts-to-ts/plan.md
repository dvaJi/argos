# Plan

## Conversion set (35 files)

- `scripts/`: 30 files → `.ts` (includes `.js` renames `smoke-duckdb-vss.js`,
  `installVss.js`; excludes `afterPack.js`/`notarize.js` which stay).
- `apps/daemon/build.mjs` → `build.ts`; `apps/desktop/build/generate-version-files.mjs`
  → `.ts`; `packages/ui/scripts/storybook-{screenshots,record,coverage}.mjs` → `.ts`.

## Approach

1. Mechanical conversion in parallel batches (subagents): rename, add light types,
   convert whole-file read/write to `Bun.file()`/`Bun.write()` (skill pattern table),
   keep directory ops and `node:child_process` as-is, update in-file usage strings.
   No `git` commands inside batches (index lock); plain file writes/deletes only.
2. Reference updates (central): root/daemon/ui `package.json` scripts,
   `knip.json` entry/project globs, `apps/desktop/test/main/scripts/signCuaHelper.test.ts`
   import, `apps/daemon` src comments referencing `build.mjs`, `docs/README.md`,
   `docs/guides/getting-started.md`, `docs/guides/plugin-packaging.md`,
   `.agents/skills/bun-file-io/SKILL.md`, `.agents/skills/fork-sync/ported-files.md`,
   `apps/desktop/build/VERSION-README.md`.
3. Semantic fixes inside converted scripts: `sdd-guard.ts` `RELEASE_PATTERNS` exempt
   `.ts` names of the release scripts; `architecture-guard.ts` bun-file-io rule scope
   moves from `scripts/*.mjs` to bun-run `.ts` scripts (hooks stay excluded);
   `bump-tap.ts` generated-file banner text.
4. Typecheck wiring: `scripts/tsconfig.json` (bun + node types, no-strict, noEmit),
   root devDep `@types/bun`, root `typecheck:scripts`, added to `check` and to
   prcheck guardrails.
5. `node` → `bun`: `apps/daemon` build, `packages/ui` storybook scripts, docs
   examples. Playwright e2e keeps `node`.

## Affected interfaces

- package.json script names unchanged (CI, docs, muscle memory keep working);
  only their command strings change.
- `lint:sdd` release exemptions and `lint` (bun-file-io rule) keep enforcing the
  same policy against the new extensions.

## Compatibility

- `bun` executes `.ts` natively; no build step for scripts. electron-builder keeps
  loading the two Node hooks unchanged.
- knip continues to see scripts via updated entry globs.

## Test strategy

- Run every guard: `bun run lint`, `lint:agent-docs`, `lint:repo-hygiene`,
  `lint:daemon-tests`, `lint:sdd --base master`.
- `bun run knip`, `bun run architecture:baseline` (idempotent baseline),
  `typecheck:scripts`, `bun run format` + `bun run check`.
- Spot-run converted runtime scripts with real flags where cheap
  (`distro:check`, `plugin:validate`).
- Full diff review of every converted file against its `.mjs` original.
