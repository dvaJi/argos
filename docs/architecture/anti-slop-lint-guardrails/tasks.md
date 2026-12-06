# Tasks — Anti-Slop Lint Guardrails

Order matters: each task maps to one or more commits; `bun run lint` must pass after every commit.

## Phase 0 — Adopt preset

- [x] T0.1 Add `@cloudflare/oxlint-config@0.2.0` (exact) to root devDependencies; `bun install`; confirm lockfile adds no `tsrs`. *(4 packages installed; `tsrs` appears in bun.lock only as optional-peer metadata, not installed.)*
- [x] T0.2 Replace `.oxlintrc.json` with `oxlint.config.ts` per plan Phase 0 (extends, `typeAware: false`, type-aware rules off, D1/D2/D4 offs, port Argos React rules + ignorePatterns incl. `**/test/**`). *(10 Argos-only React rules ported; plugins union `eslint, import, jsx-a11y, oxc, promise, react, typescript, unicorn, vitest`.)*
- [x] T0.3 Sweep first run: temp-off remaining failing rules; record each as adoption debt. *(Sweep 2026-12-04: ~6.1k findings across 46 preset rules, all temp-off'd in `oxlint.config.ts` grouped by phase — autofix style (24), small manual (23), quality (12) — plus `reportUnusedDisableDirectives: off` (14 stale directives; some may revive when Phase 1 rules return) and `no-unused-vars: off` (D5 enablement is T1.2).)*
- [x] T0.4 Verify CI/hooks unaffected. *(`.github/workflows/prcheck.yml` runs `bun run lint` — same script, automatically covered; no husky/lint-staged files exist.)*
- [x] T0.5 `bun run format` + `bun run lint` + `bun run typecheck` + `bun test`; update AGENTS.md lint section. *(format ✓ no extra files touched; full lint ✓ 3 guards + `oxlint --deny-warnings` exit 0; typecheck ✓ 17/17 turbo tasks; desktop tests ✓ 219 files / 1888 tests (first run had 3 flaky import-timing failures, clean on rerun); daemon tests ✓ 667/667; AGENTS.md updated.)*

## Phase 1 — Mechanical autofixes

- [x] T1.1 `array-type` → `Array<T>` autofix commit (D3, ~3,613); format after; typecheck + spot build `@argos/ui`. *(Commit `51952d62`: 552 files, +3,546/−3,373; two `--fix` passes for nested generics; lint/typecheck/@argos/ui build green.)*
- [x] T1.2 Adopt nkzw `no-unused-vars` variant (D5): import autofix, `^_` renames, reach green. *(Commit `18a057a1`: single finding — dropped unused `reactCompilerPreset` binding in packages/ui/vite.config.ts.)*
- [x] T1.3 Batched autofix commits for preset style fallout. *(Commit `783bd8bc`: 22 rules enabled, 693 files, ~5.3k findings fixed. Hand-fixed fixer damage: Set literals keeping Array<T> annotations (mcpServerForm, onboardingResume), `.at(-1)` undefined leakage (deepResearchServer, useMessageWindow, text_splitter, injectionPort), push merges (contextMenuHelper, mcp.ts), 13 stale `"utf-8"` test assertions (encoding-identifier fixer changes real call args; Node accepts both). `consistent-type-imports` re-offed with reason: 40 `import("m").Type` annotations, mostly ambient .d.ts.)*
- [x] T1.4 `ban-ts-comment`: 5 `@ts-ignore` → typed fixes. *(Commit `fc616e7c`: preload window bridges declared via `declare global { interface Window }`; config-migration deletes use optional-property cast.)*
- [x] T1.5 Enable `promise/catch-or-return`; triage findings. *(Commit `fc950612`: 20 dropped-promise sites converted to the repo-standard `void` convention; `reportUnusedDisableDirectives` deferred to T2.8 since most stale directives suppress Phase 2 rules.)*

## Phase 2 — Debt burn-down (one rule per commit)

- [x] T2.1 `quality/no-chained-type-assertions`: fix 96 (commit `c4aa2f16`). All `as unknown as` chains routed through the audited `unsafeCoerce<T>()` helper (`packages/shared/src/lib/coerce.ts`, spec decision D11 — every coercion greppable + reviewable; new call sites need a justifying comment). Rule now enforced with zero findings.
- [x] T2.7 Remainder: `quality/no-object-parameters` (generic constraint instead of `object`, `agentToolResultEnvelope`) and `quality/no-reflect-apply` (typed `.apply` call, presenter/index) fixed and enabled; 4 further rules enabled at zero findings: `no-reduce-accumulator-copy`, `no-reflect-get`, `no-unknown-type-aliases`, `no-widen-then-assert`.
- [ ] T2.2 `no-explicit-any`: 510 findings — backlog (see below).
- [ ] T2.3 `no-non-null-assertion` (+ confusing variant): 186 findings — backlog.
- [ ] T2.4 `quality/no-unsafe-dictionary-type`: 648 `Record<string, unknown>` dictionaries — backlog.
- [ ] T2.5 `quality/no-unknown-returns`: 176 findings — backlog.
- [ ] T2.6 `quality/no-known-value-widening`: 377 findings — backlog.
- [x] T2.x backlog also includes: `no-conditional-empty-object-spread` (192), `quality/no-array-filter-map` — **done** (commit `54d461e1`: 35 filter/map chains → single-pass flatMap; rule enforced at zero findings), `typescript/consistent-type-imports` (40).
- [ ] T2.8 Re-enable every Phase 0 temp-off (or document its permanent `off` in this file). *Style/small-fix rules re-enabled in Phase 1 commits; `reportUnusedDisableDirectives` deferred to the end of T2.2–T2.6 backlog work (most stale directives suppress `no-explicit-any`/`no-require-imports` that return then).*

**Phase 2 backlog policy (recorded 2026-12-04):** the 8 rules above stay `off` with exact counts pinned as comments in `oxlint.config.ts`; counts only go down. Each rule gets its own enable+fix commit — they are domain-by-domain refactors (typed records, real error types, boundary parsing), not mechanical fixes. Lint is green at every commit in between.

## Phase 3 — @shadcn/lint

- [x] T3.1 Install + pin `@shadcn/lint@0.2.5`; register in `jsPlugins`; `settings.shadcn.ui` = `#shadcn/components` (the import prefix all UI primitives use). *(Commit `6f9c15d3`.)*
- [x] T3.2 Overrides per D8 (`packages/ui/shadcn/**` exempt) + `apps/mobile/**` (NitroUI is a separate design system).
- [x] T3.3–T3.5 measure + enable what is green: `shadcn/require-static-classes` enabled after converting 12 dynamic className constructions to `cn()` with static strings. Remaining rules are the Phase 3 ratchet backlog with exact counts pinned in `oxlint.config.ts`: `no-restyle` 2393 (needs per-component contracts pass), `no-arbitrary-values` 509, `no-unknown-classes` 156 (custom classes need `@utility` migration — samples show mostly app classes, not slop), `no-inline-styles` 141, `no-raw-colors` 103.
- [ ] T3.6 (Optional) backlog enablement of the five rules above, rule-by-rule.

## Phase 4 — landmines

- [x] T4.1 Install + pin `@interfere/landmines@0.4.0`; loads under Bun via `jsPlugins` (the TS-config `extends` form with string paths is not supported by oxlint 1.96 — rules are enabled explicitly instead).
- [ ] T4.2 Un-ignore `**/test/**` (D9): **still deferred.** Reality check (2026-12-06, per PR review): `oxlint.config.ts` line 35 still carries `**/test/**` — the `test/` directories (apps/desktop/test, apps/daemon/test, packages/*/test) are NOT linted; only co-located `*.test.*` files are (since Phase 0), now under the full ruleset minus scoped test-idiom exemptions. Measured 2026-12-05 pre-fix fallout for the dirs: 4,023 findings (array-type 3,115 + ~600 autofixable; chained 158 — now exempt in tests; landmines cold-start 38 / fixed-sleep 32 / unsignaled-poll 23 / conditional-expect 18 armed-dormant; small ~46). An autofix + codemod attempt broke 135 test assertions (semantic fixers change runtime values tests depend on) — the dirs re-land file-by-file with per-file test runs. The landmines test-refactor rules are armed (`error`) but dormant while the ignore stands.
- [x] T4.3/T4.4 Enable the landmines subset that is green over production code: `no-conditional-expect`, `strict-msw`, `no-stale-render-assertion`, `no-project-max-workers`, `no-self-container-query`, `no-parameter-branch`, `no-imported-mutation`, `no-elapsed-time-bound`, `no-cold-start-in-test`, `no-styling-class-assertion`, `no-clipboard-read-text`, `no-fixed-sleep`, `no-unsignaled-poll`, `no-shared-signal`. Fixed 3 real `no-silent-catch` findings it surfaced immediately (ChatPage ×2, apps/mobile) and documented the legitimate deferred-rejection pattern in daemon/index with a justified disable.
- [ ] T4.5 Phase 4 ratchet backlog (armed rules; counts surface when the D9 ignore re-lands - 2026-12-05 D9 sweep numbers, only go down): `landmines/no-cold-start-in-test` 38 (spawn -> beforeAll), `landmines/no-fixed-sleep` 32 (fake timers / awaited signals), `landmines/no-unsignaled-poll` 23, `landmines/no-conditional-expect` 18, `landmines/no-test-doubles` 84 (deferred per D10). `no-silent-catch` cleared (49 handlers now log); `no-cold-import-in-test` armed with test-file scope exempt (vi.mock ordering / module-state resets), remaining co-located sites fixed.
- [ ] T4.6 Restriction/pedantic/style categories: not adopted (D7).

## Phase 5 — Close out

- [ ] T5.1 Re-measure baseline table; record deltas here.
- [ ] T5.2 Final AGENTS.md/DEVELOPMENT doc pass.
- [ ] T5.3 Archive this folder to `docs/archives/anti-slop-lint-guardrails/`.
