# Anti-Slop Lint Guardrails

## User need

AI coding agents optimise for green checks, not true code. Left ungoverned they write chained type assertions, `unknown` plumbing, fake test signals, and off-design-system Tailwind. We need lint guardrails that reject low-evidence patterns with actionable messages, so the honest path is the only one that lints.

Sources evaluated (2026-12-04):

| Project | Shape | Verdict |
| --- | --- | --- |
| `dmmulroy/anti-slop` (6.6k★) | Vendored Oxlint plugin, 19 rules | Don't vendor: 12 of 19 rules already adopted by `@nkzw/oxlint-config` (`quality/` plugin); the 7 excluded rules carry ~4,500 violations of comment/narrowing noise |
| `cloudflare/oxlint-config` (via `@nkzw/oxlint-config` 4.1.x) | Shared preset (npm), curated base + `quality/` rules | **Chosen vehicle** for type-slop rules |
| `shadcn-ui/lint` (3.8k★) | npm Oxlint/ESLint plugin, Tailwind design-system rules | **Adopt** — best fit for UI guardrails, teaches the design system in error messages |
| `interfere-inc/landmines` (864★) | npm Oxlint plugin, test-honesty rules | **Adopt selectively** — correctness + suspicious subset with allowlists; restriction category conflicts with repo layout |

## Goal

Adopt the three rulesets through `@cloudflare/oxlint-config` + `@shadcn/lint` + a landmines subset, phased so `bun run lint` is green at every commit, burning measured debt down rule-by-rule following the Cloudflare migration workflow (one rule per commit, each either fixed or documented as permanently off).

## Baseline (measured 2026-12-04, production code unless noted)

| Metric | Count | Enforced by |
| --- | --- | --- |
| `as unknown as` chained assertions | 104 | `quality/no-chained-type-assertions` |
| `Record<string, unknown>` (upper bound) | 646 | `quality/no-unsafe-dictionary-type` |
| `: unknown` annotations (returns subset enforced) | 1,231 | `quality/no-unknown-returns` |
| `: any` + `as any` | 297 + 304 | `no-explicit-any` |
| Non-null assertions | ~160 | `no-non-null-assertion` |
| `@ts-ignore` | 5 | `ban-ts-comment` |
| `Reflect.get/apply`, `: object` params, conditional `{}` spreads | 1 / 2 / 6 | `quality/*` |
| `T[]` style annotations (vs 333 `Array<T>`) | 3,613 | `array-type: generic` |
| console calls (production) | 1,415 | kept off (D1) |
| `instanceof` | 430 | kept off (D2) |
| Arbitrary Tailwind values | 825 | `shadcn/no-arbitrary-values` |
| Raw palette colors (82 files) | 649 | `shadcn/no-raw-colors` |
| Inline styles / template-literal classNames | 78 / 227 | `shadcn/no-inline-styles` / `require-static-classes` (later) |
| Test files (currently oxlint-ignored) | 352 | un-ignored in Phase 4 |
| `vi.mock(` / `vi.fn(` in tests | 325 / 821 | mock policy unchanged (D10) |
| `setTimeout(` in tests | 41 | landmines `no-fixed-sleep` |

## Spike results (2026-12-04, sandbox in temp, oxlint 1.96.0 + Bun 1.4.4)

1. `oxlint.config.ts` loads under Bun. ✓
2. Extending the Cloudflare preset without `tsrs` fails ("Failed to find type-aware linter executable"). Fixed by root `options: { typeAware: false }` + explicit `off` for the ~17 type-aware rules. ✓
3. Fallback validated: registering `@nkzw/oxlint-config/quality/index.js` alone via `jsPlugins` works if the preset is ever dropped. ✓
4. `tsrs` is an optional peer dep in both preset packages; quality rules are ESTree/scope-based and need no type checker. ✓

## Decisions (all resolved)

- **D1** `no-console`: off (1,415 existing calls; revisit as a separate ratchet).
- **D2** `@nkzw/no-instanceof`: off (430 idiomatic uses in Electron/Node code).
- **D3** `@typescript-eslint/array-type`: adopt `Array<T>` — one mechanical autofix commit.
- **D4** `react/exhaustive-deps`: stays off.
- **D5** `no-unused-vars`: adopt nkzw variant (args ignored, `^_` prefix, import autofix).
- **D6** No `tsrs`. Type safety stays with `bun check` (`bun run typecheck`). Add syntactic `promise/catch-or-return` as partial floating-promise coverage.
- **D7** landmines scope: `correctness` config + selected `suspicious` rules with allowlists. `restriction`, `pedantic`, `style` categories not adopted (conflict with `scripts/` layout, comment conventions, size profile).
- **D8** `@shadcn/lint`: component-definition directories (`packages/ui/shadcn/**`) exempt from `no-restyle`; token rules stay on everywhere.
- **D9** `**/test/**` stays in ignorePatterns until Phase 4, then un-ignored.
- **D10** Test mock policy unchanged (`vi.mock` stays; `no-module-mocking` / `no-test-doubles` not adopted — testing-strategy rewrite is out of scope).
- **D11** (added during Phase 2, commit `c4aa2f16`) Chained `as unknown as` casts are banned via `quality/no-chained-type-assertions`; the single audited escape hatch is `unsafeCoerce<T>()` in `packages/shared/src/lib/coerce.ts`. Every coercion call site is greppable and must carry a justifying comment. Prefer parsers, schemas, or named type guards.
- **D12** (added during Phase 4) Landmines rules that only fire in test files stay dormant while `**/test/**` is ignored (D9); the co-located `*.test.*` files are linted, so `no-test-doubles` (84 findings) remains off per D10 until the mock policy is revisited.

## Acceptance criteria

1. Root lint config is `oxlint.config.ts` extending `@cloudflare/oxlint-config@0.2.0` (exact pin), `typeAware: false`, no `tsrs` dependency, oxlint stays 1.96.0 (catalog).
2. All 12 `quality/*` rules enforced as errors; D1–D5 applied; Argos-specific React rules preserved.
3. `bun run lint` green at every commit; each rule enabled in its own commit with fixes or a documented permanent `off`.
4. `@shadcn/lint` active with monorepo settings; `no-raw-colors` + `no-arbitrary-values` at zero violations (or explicit contracts/allowlists).
5. landmines correctness + chosen suspicious rules active over un-ignored test files, with per-file allowlists where legacy exists.
6. Baseline debt table reduced: chained assertions 104→0, `any` ~600→0, non-null ~160→0, `@ts-ignore` 5→0, dictionaries 646→0 (or explicit documented allow).
7. AGENTS.md lint guidance updated for the new config.

## Constraints

- Bun 1.4.4 runtime; lint script shape unchanged: `... && oxlint --deny-warnings .`
- The three guard scripts (`architecture-guard`, `agent-cleanup-guard`, `route-catalog-drift-guard`) unchanged.
- Single root config (verified: no nested oxlint configs in packages/apps).
- Conventional commits, subjects ≤ 50 chars.
- oxlint `reportUnusedDisableDirectives` (from preset) makes disable comments self-cleaning.

## Non-goals

- Type-aware lint rules (`tsrs`, floating-promise detection) — deferred; `bun run typecheck` covers type errors.
- landmines `restriction`/`pedantic`/`style` categories, `no-comments`.
- Rewriting the test mocking strategy.
- anti-slop rules nkzw excluded: `require-safety-comment-for-type-assertion`, `no-runtime-typeof`, `no-unknown-parameters`, `no-module-mocking`, `no-shape-in-symbol-names`, `require-readable-spacing`.
- `shadcn/no-restyle` contracts and `no-inline-styles` enforcement — optional follow-up after the token rules bed in.

## Open questions

None. Spike results and user decisions (D1–D10) resolved all items.
