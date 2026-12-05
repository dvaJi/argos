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
- [ ] T2.x backlog also includes: `no-conditional-empty-object-spread` (192), `quality/no-array-filter-map` (48), `typescript/consistent-type-imports` (40).
- [ ] T2.8 Re-enable every Phase 0 temp-off (or document its permanent `off` in this file). *Style/small-fix rules re-enabled in Phase 1 commits; `reportUnusedDisableDirectives` deferred to the end of T2.2–T2.6 backlog work (most stale directives suppress `no-explicit-any`/`no-require-imports` that return then).*

**Phase 2 backlog policy (recorded 2026-12-04):** the 8 rules above stay `off` with exact counts pinned as comments in `oxlint.config.ts`; counts only go down. Each rule gets its own enable+fix commit — they are domain-by-domain refactors (typed records, real error types, boundary parsing), not mechanical fixes. Lint is green at every commit in between.

## Phase 3 — @shadcn/lint

- [ ] T3.1 Install + pin `@shadcn/lint`; register in `jsPlugins`; set `settings.shadcn` from actual UI import style (inspect first).
- [ ] T3.2 Overrides per D8 (`packages/ui/shadcn/**` exempt from `no-restyle`).
- [ ] T3.3 Enable `no-arbitrary-values`; triage 825 (fix or contracts) to green.
- [ ] T3.4 Enable `no-raw-colors`; triage 649 / 82 files to green.
- [ ] T3.5 Enable `no-unknown-classes` + `require-static-classes`; triage 227 template-literal classNames.
- [ ] T3.6 (Optional) `no-inline-styles` (78) and `no-restyle` contracts.

## Phase 4 — landmines

- [ ] T4.1 Install + pin `@interfere/landmines`; mini-spike plugin load under Bun.
- [ ] T4.2 Un-ignore `**/test/**` (D9); fix fallout of existing rules across 352 test files (staged: daemon → desktop → packages).
- [ ] T4.3 Enable landmines `correctness` config (verify MSW usage before `strict-msw`).
- [ ] T4.4 Enable suspicious subset with allowlists: `no-fixed-sleep` (41), `no-flake-masking` (Playwright CI retries), `no-unsignaled-poll`, `no-imported-mutation`, `no-cold-start-in-test`, `no-cold-import-in-test`.
- [ ] T4.5 Evaluate remaining suspicious rules cheap to adopt; `no-test-doubles` deferred (D10). `bun run test` + `e2e:smoke` green.

## Phase 5 — Close out

- [ ] T5.1 Re-measure baseline table; record deltas here.
- [ ] T5.2 Final AGENTS.md/DEVELOPMENT doc pass.
- [ ] T5.3 Archive this folder to `docs/archives/anti-slop-lint-guardrails/`.
