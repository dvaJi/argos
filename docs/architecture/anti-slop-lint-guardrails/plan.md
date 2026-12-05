# Plan — Anti-Slop Lint Guardrails

## Implementation approach

Five phases. Every phase lands as passing `bun run lint`; inside phases, one rule per commit (fixes or documented `off`) following the Cloudflare preset's documented migration workflow.

### Phase 0 — Adopt the preset (single passing commit)

1. Root `devDependencies`: add `@cloudflare/oxlint-config` at exact `0.2.0` (brings `@nkzw/oxlint-config@4.1.0`, `@nkzw/eslint-plugin`, `eslint-plugin-no-only-tests`). No `tsrs`. `oxlint` stays `catalog:` (resolves 1.96.0).
2. Delete `.oxlintrc.json`, add `oxlint.config.ts`:
   - `extends: [cloudflare]`, `env: cloudflare.env`, `ignorePatterns: cloudflare.ignorePatterns` plus Argos' current entries (`dist/out/build/resources/scripts/runtime/docs`, `**/test/**` per D9, dot-dirs, `routeTree.gen.ts`, …).
   - `options: { typeAware: false }` + explicit `off` for the ~17 type-aware rules captured in the spike (D6).
   - Policy offs: `no-console`, `@nkzw/no-instanceof`, `react/exhaustive-deps` (D1, D2, D4).
   - Port Argos-specific React rules missing from nkzw (diff Argos' set against nkzw's; e.g. `react/invariant`, `react/rule-suppression`, `react/syntax`, `react/todo`, `react/capitalized-calls`, `react/exhaustive-effect-dependencies`, `react/hooks`, `react/memo-dependencies`, `react/no-deriving-state-in-effects`, `react/void-use-memo`).
   - New plugins arriving via preset: `import`, `jsx-a11y`, `promise` — expect first-run fallout, handle in the same commit by temporary `off`s recorded as adoption debt.
3. Sweep: run `oxlint --deny-warnings .`, temp-off whatever still fails, list each in the commit body for later phases.
4. Verify no git hooks break (no husky/lint-staged files found in repo; confirm CI only calls `bun run lint`).

### Phase 1 — Mechanical autofix commits (separate commits, cheap review)

- `array-type` → `Array<T>` (D3, ~3,613 annotations; `oxlint --fix` if the rule ships a fixer, else codemod). Run `bun run format` after.
- `no-unused-vars` nkzw variant (D5): import autofix, then manual `^_` renames to green.
- Preset style autofix fallout (`prefer-node-protocol`, `object-shorthand`, `curly`, `unicorn/*` fixables) in batched autofix commits.
- `ban-ts-comment`: convert 5 `@ts-ignore` → `@ts-expect-error` with descriptions.
- Enable `promise/catch-or-return` (D6): triage findings, fix or temp-off with follow-up note.

### Phase 2 — Real debt burn-down (one rule per commit)

Order chosen by value/effort: `quality/no-chained-type-assertions` (104) → `ban-ts-comment` remainder → `no-explicit-any` (~600) → `no-non-null-assertion` + `no-confusing-non-null-assertion` (~160) → `quality/no-unsafe-dictionary-type` (≤646) → `quality/no-unknown-returns` (subset of 1,231) → `quality/no-known-value-widening` / `no-widen-then-assert` (enable, measure, fix) → remainder (`no-object-parameters` 2, `no-reflect-*` 1, `no-conditional-empty-object-spread` 6, `no-reduce-accumulator-copy`, `no-array-filter-map` multiline chains). Re-enable or permanently document every Phase 0 temp-off.

### Phase 3 — `@shadcn/lint`

1. Install `@shadcn/lint` (exact pin; peer oxlint ≥1.80 satisfied). Register in `jsPlugins`.
2. `settings.shadcn`: inspect how apps import UI components first (`@argos/ui` subpaths vs `#shadcn` alias) and set `ui`/`componentImports` accordingly; `themeImports` for the UI theme stylesheet if tokens live in an imported package CSS.
3. Overrides (D8): `packages/ui/shadcn/**` component definitions off for `no-restyle` only; token rules (`no-raw-colors`, `no-arbitrary-values`, `no-unknown-classes`, `require-static-classes`) stay on everywhere.
4. Enable `no-arbitrary-values` (825 findings): triage → fix or per-rule contracts. Then `no-raw-colors` (649 across 82 files). Then `no-unknown-classes` + `require-static-classes` (227 template-literal classNames). Measure each before enabling; use rule-level `allow`/contracts, not file ignores.
5. Optional follow-up: `no-inline-styles` (78), `no-restyle` with contracts.

### Phase 4 — landmines (test honesty)

1. Install `@interfere/landmines` (exact pin; peer oxlint ≥1.81 satisfied). Mini-spike first: confirm the plugin loads under Bun the same way the preset did.
2. Remove `**/test/**` from ignorePatterns (D9) **before** enabling landmines; run existing ruleset over the 352 test files and fix fallout in staged commits (per area: `apps/daemon/test` → `apps/desktop/test` → `packages/*/test`).
3. Enable landmines `correctness` config (`no-conditional-expect`, `no-silent-catch`, `no-project-max-workers`, `no-stale-render-assertion`, `no-self-container-query`; `strict-msw` only if MSW is actually used — verify).
4. Enable suspicious subset with per-file allowlists (D7, D10): `no-fixed-sleep` (41), `no-flake-masking` (Playwright CI `retries: 1` needs an allowlist entry or acceptance), `no-unsignaled-poll`, `no-imported-mutation`, `no-cold-start-in-test`, `no-cold-import-in-test`. Defer `no-test-doubles` (D10).
5. Restriction/pedantic/style categories: not adopted (D7).

### Phase 5 — Ratchet + docs

Re-measure the baseline table, update AGENTS.md lint guidance, move this folder to `docs/archives/` when done.

## Affected interfaces

- Root `package.json` (devDeps), `.oxlintrc.json` (deleted), `oxlint.config.ts` (new), AGENTS.md (docs).
- No runtime code, no route contracts, no presenter changes. Renderer/daemon source changes are rule-fix commits only.
- `docs/architecture/anti-slop-lint-guardrails/` (this folder).

## Data flow

None — tooling and configuration only.

## Compatibility

- oxlint stays pinned via catalog (1.96.0); presets are exact-pinned to make upgrades deliberate (`@cloudflare/oxlint-config@0.2.0` ↔ `@nkzw/oxlint-config@4.1.0`).
- `bun x oxlint`/`bun run lint` verified working with TS config in the spike; CI runs the same script.
- The spike sandbox (temp `oxlint-spike`) is disposable reference material, not committed.
- Rollback per commit: revert the single commit; config is one file.

## Test strategy

- After every commit: `bun run lint`, `bun run typecheck`, `bun test` (daemon) and desktop/UI vitest suites for phases touching tests.
- Phase 1 autofix commits additionally: `bun run format:check`, and spot-build one workspace (`bun run build --filter @argos/ui`) to catch fixer damage.
- Phase 3: visual spot-check of touched UI (arbitrary values/colors often encode real intent — verify each triaged class against rendered output where unclear).
- Phase 4: full `bun run test` + `e2e:smoke` after un-ignoring test dirs.
