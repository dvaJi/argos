import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

/**
 * Argos lint configuration.
 *
 * Extends @cloudflare/oxlint-config (which pulls @nkzw/oxlint-config 4.1.x and
 * its `quality/` plugin: 12 of anti-slop's rules). Type-aware rules are
 * disabled because type safety is enforced by `bun run typecheck` (`bun
 * check`) and no `tsrs` backend is installed.
 *
 * Policy decisions and the adoption-debt ratchet live in
 * docs/architecture/anti-slop-lint-guardrails/.
 */
export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns: [
    ...(cloudflare.ignorePatterns ?? []),
    ".gitignore",
    ".github",
    ".cursor",
    ".vscode",
    "**/build/**",
    "**/resources/**",
    "**/scripts/**",
    "**/runtime/**",
    "**/docs/**",
    // D9 (deferred slice): re-lands once the test-dir fallout is triaged.
    // Measured 2026-12-05 pre-fix: 4023 findings (array-type 3115 and
    // ~600 more autofixable; chained 158; landmines cold-start 38 /
    // fixed-sleep 32 / unsignaled-poll 23 / conditional-expect 18; small
    // ~46). Autofix + codemod attempt broke 109+6 test assertions via
    // semantic fixers — per-failure triage required. See tasks.md T4.2.
    "**/test/**",

    "**/src/shared/**",
    "**/src/shadcn/**",
    "**/routeTree.gen.ts",
    // Built by apps/mobile/scripts/build-terminal-page.ts (bundled xterm.js).
    "apps/mobile/src/terminal/page.gen.ts",
    ".agents",
    ".claude",
    ".commandcode",
    ".react-doctor",
    ".turbo",
    "apps/mobile/.nitro",
    "apps/mobile/Modules/*/nitrogen",
  ],
  options: {
    typeAware: false,
    // Phase 2 debt: most stale eslint-disable directives here suppress
    // no-explicit-any / no-require-imports, which return when Phase 2
    // rules are enabled. Re-enable this option and delete genuinely
    // stale directives together, at Phase 2 completion (T2.8).
    reportUnusedDisableDirectives: "off",
  },
  plugins: ["eslint", "import", "jsx-a11y", "oxc", "promise", "react", "typescript", "unicorn", "vitest"],
  jsPlugins: [
    { name: "shadcn", specifier: "@shadcn/lint" },
    { name: "landmines", specifier: "@interfere/landmines" },
  ],
  settings: {
    shadcn: {
      ui: "#shadcn/components",
    },
  },
  overrides: [
    {
      // Component definitions own their styling (D8).
      files: ["packages/ui/shadcn/**"],
      rules: {
        "shadcn/no-arbitrary-values": "off",
        "shadcn/no-inline-styles": "off",
        "shadcn/no-raw-colors": "off",
        "shadcn/no-restyle": "off",
        "shadcn/no-unknown-classes": "off",
        "shadcn/require-static-classes": "off",
      },
    },
    {
      // apps/mobile (NitroUI) is not part of the @argos/ui design system.
      files: ["apps/mobile/**"],
      rules: {
        "shadcn/no-arbitrary-values": "off",
        "shadcn/no-inline-styles": "off",
        "shadcn/no-raw-colors": "off",
        "shadcn/no-restyle": "off",
        "shadcn/no-unknown-classes": "off",
        "shadcn/require-static-classes": "off",
        // bun lint (Bun 1.5 engine) false-positives on `ref={controller.setView}`
        // in Terminal.tsx: TerminalController.view is a plain class field, not a
        // React ref, so assigning it from a callback ref is legal (oxlint 1.97
        // had no react/refs rule and passed clean).
        "react/refs": "off",
      },
    },
    {
      // Ambient declarations legitimately reference types via import().
      files: ["**/*.d.ts"],
      rules: {
        "typescript/consistent-type-imports": "off",
      },
    },
    {
      // D10: mock stubs legitimately coerce to typed interfaces (chained
      // casts stay banned in product code). vitest's importOriginal<T =
      // typeof import(...)>() idiom also needs import() type annotations.
      files: ["**/*.{test,spec}.{ts,tsx}", "**/test/**"],
      rules: {
        "quality/no-chained-type-assertions": "off",
        "typescript/consistent-type-imports": "off",
        // vi.mock ordering + per-test module-state resets require dynamic
        // imports inside component/store tests.
        "landmines/no-cold-import-in-test": "off",
      },
    },
  ],
  rules: {
    // === Adoption debts: enabled rule-by-rule in later phases ===
    // Sweep 2026-12-04 (Phase 0 adoption commit): 46 preset rules report ~6.1k
    // findings on existing code. Each gets its own enable+fix or stay-off
    // commit per the Cloudflare migration workflow.
    // Phase 1 (mechanical autofix commits): completed in commit series —
    // array-type (51952d62), no-unused-vars (18a057a1), style autofixes (783bd8bc).
    // Phase 1/2 (small manual fixes):
    "@nkzw/require-use-effect-arguments": "off",
    "@typescript-eslint/no-empty-object-type": "off",
    "@typescript-eslint/no-import-type-side-effects": "off",
    "@typescript-eslint/no-require-imports": "off",
    // Phase 2 debt (40 findings, not autofixable): `import("m").Type`
    // annotations. Enabled with `**/*.d.ts` exempt (ambient declarations);
    // source-file findings converted to top-level type imports.
    "typescript/consistent-type-imports": "error",
    "landmines/no-cold-import-in-test": "error",
    "array-callback-return": "off",
    eqeqeq: "off",
    "import/export": "off",
    "import/no-namespace": "off",
    "no-case-declarations": "off",
    "no-empty": "off",
    "no-promise-executor-return": "off",
    "no-useless-assignment": "off",
    "oxc/no-accumulating-spread": "off",
    "prefer-arrow-callback": "off",
    "prefer-object-has-own": "off",
    "preserve-caught-error": "off",
    "react/button-has-type": "off",
    "react/jsx-no-target-blank": "off",
    "react/no-unescaped-entities": "off",
    "unicorn/consistent-function-scoping": "off",
    "unicorn/no-hex-escape": "off",
    "unicorn/prefer-dom-node-append": "off",
    "unicorn/prefer-structured-clone": "off",
    "unicorn/prefer-top-level-await": "off",
    // === Phase 2 ratchet backlog (exact counts from the 2026-12-04 sweep).
    // Enabled rule-by-rule with fixes in dedicated commits; counts only go
    // down. See docs/architecture/anti-slop-lint-guardrails/tasks.md T2.x. ===
    "no-explicit-any": "off", // 510 (297 `: any` + 304 `as any` upper bounds)
    "no-non-null-assertion": "off", // 186
    "quality/no-known-value-widening": "off", // 377
    "quality/no-unknown-returns": "off", // 176
    "quality/no-unsafe-dictionary-type": "off", // 648 `Record<string, unknown>` dictionaries

    // === Argos policy (spec decisions D1, D2, D4) ===
    "@nkzw/no-instanceof": "off",
    "no-console": "off",
    "react/exhaustive-deps": "off",

    // === D6: partial floating-promise coverage (syntactic; `void fn()` fire-and-forget is allowed) ===
    "promise/catch-or-return": "error",

    // === Design-system guardrails (Phase 3; definitions + apps/mobile exempt via overrides) ===
    "shadcn/require-static-classes": "error",
    // === Phase 4: landmines (test-honesty rules; correctness+suspicious).
    // Most fire only in test files — dormant while **/test/** is ignored (D9). ===
    "landmines/no-conditional-expect": "error",
    "landmines/strict-msw": "error",
    "landmines/no-stale-render-assertion": "error",
    "landmines/no-project-max-workers": "error",
    "landmines/no-self-container-query": "error",
    "landmines/no-parameter-branch": "error",
    "landmines/no-imported-mutation": "error",
    "landmines/no-elapsed-time-bound": "error",
    "landmines/no-cold-start-in-test": "error",
    "landmines/no-styling-class-assertion": "error",
    "landmines/no-clipboard-read-text": "error",
    "landmines/no-fixed-sleep": "error",
    "landmines/no-unsignaled-poll": "error",
    "landmines/no-shared-signal": "error",
    "landmines/no-flake-masking": "error",
    "landmines/no-silent-catch": "error",
    // === Phase 4 ratchet backlog (armed rules surface their counts when the
    // D9 test-dir ignore re-lands; only go down) ===
    "landmines/no-test-doubles": "off", // 84 - D10: mock policy unchanged

    // === Phase 3 ratchet backlog (counts from the 2026-12-04 sweep; only go down) ===
    "shadcn/no-arbitrary-values": "off", // 509
    "shadcn/no-inline-styles": "off", // 141
    "shadcn/no-restyle": "off", // 2393 — needs per-component contracts pass
    "shadcn/no-unknown-classes": "off", // 156 — custom classes need @utility migration or allowlist

    // === Argos React rules not covered by the preset ===
    "react/capitalized-calls": "error",
    "react/exhaustive-effect-dependencies": "error",
    "react/hooks": "error",
    "react/invariant": "error",
    "react/memo-dependencies": "error",
    "react/no-deriving-state-in-effects": "error",
    "react/rule-suppression": "error",
    "react/syntax": "error",
    "react/todo": "error",
    "react/void-use-memo": "error",

    // === Type-aware rules require tsrs (D6) ===
    "@typescript-eslint/await-thenable": "off",
    "@typescript-eslint/no-floating-promises": "off",
    "@typescript-eslint/no-for-in-array": "off",
    "@typescript-eslint/no-misused-promises": "off",
    "@typescript-eslint/require-array-sort-compare": "off",
    "@typescript-eslint/return-await": "off",
    "typescript/no-confusing-non-null-assertion": "off",
    "typescript/no-floating-promises": "off",
    "typescript/no-misused-promises": "off",
    "typescript/no-unnecessary-type-assertion": "off",
    "typescript/no-unsafe-argument": "off",
    "typescript/no-unsafe-assignment": "off",
    "typescript/no-unsafe-call": "off",
    "typescript/no-unsafe-member-access": "off",
    "typescript/no-unsafe-return": "off",
    "typescript/no-unsafe-type-assertion": "off",
    "typescript/switch-exhaustiveness-check": "off",
    "typescript/unbound-method": "off",
  },
});
