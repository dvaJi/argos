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
    // Kept until Phase 4 lands (anti-slop-lint-guardrails D9).
    "**/test/**",
    "**/src/shared/**",
    "**/src/shadcn/**",
    "**/routeTree.gen.ts",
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
    // Phase 1 debt: re-enable when the stale eslint-disable directives are
    // triaged together with the rule re-enablements that may revive them.
    reportUnusedDisableDirectives: "off",
  },
  plugins: ["eslint", "import", "jsx-a11y", "oxc", "promise", "react", "typescript", "unicorn", "vitest"],
  rules: {
    // === Adoption debts: enabled rule-by-rule in later phases ===
    // Sweep 2026-12-04 (Phase 0 adoption commit): 46 preset rules report ~6.1k
    // findings on existing code. Each gets its own enable+fix or stay-off
    // commit per the Cloudflare migration workflow.
    // Phase 1 (mechanical autofix commits):
    "@typescript-eslint/array-type": "off",
    "@typescript-eslint/consistent-type-imports": "off",
    curly: "off",
    "import/consistent-type-specifier-style": "off",
    "no-unused-vars": "off",
    "object-shorthand": "off",
    "prefer-const": "off",
    "unicorn/catch-error-name": "off",
    "unicorn/no-typeof-undefined": "off",
    "unicorn/no-useless-promise-resolve-reject": "off",
    "unicorn/numeric-separators-style": "off",
    "unicorn/prefer-array-flat-map": "off",
    "unicorn/prefer-array-index-of": "off",
    "unicorn/prefer-array-some": "off",
    "unicorn/prefer-at": "off",
    "unicorn/prefer-import-meta-properties": "off",
    "unicorn/prefer-native-coercion-functions": "off",
    "unicorn/prefer-node-protocol": "off",
    "unicorn/prefer-number-properties": "off",
    "unicorn/prefer-set-has": "off",
    "unicorn/prefer-single-call": "off",
    "unicorn/prefer-string-raw": "off",
    "unicorn/prefer-string-replace-all": "off",
    "unicorn/prefer-string-slice": "off",
    "unicorn/text-encoding-identifier-case": "off",
    // Phase 1/2 (small manual fixes):
    "@nkzw/require-use-effect-arguments": "off",
    "@typescript-eslint/ban-ts-comment": "off",
    "@typescript-eslint/no-empty-object-type": "off",
    "@typescript-eslint/no-import-type-side-effects": "off",
    "@typescript-eslint/no-require-imports": "off",
    "array-callback-return": "off",
    eqeqeq: "off",
    "import/export": "off",
    "import/no-namespace": "off",
    "no-case-declarations": "off",
    "no-empty": "off",
    "no-explicit-any": "off",
    "no-non-null-assertion": "off",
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
    // Phase 2 (quality rules):
    "quality/no-array-filter-map": "off",
    "quality/no-chained-type-assertions": "off",
    "quality/no-conditional-empty-object-spread": "off",
    "quality/no-known-value-widening": "off",
    "quality/no-object-parameters": "off",
    "quality/no-reduce-accumulator-copy": "off",
    "quality/no-reflect-apply": "off",
    "quality/no-reflect-get": "off",
    "quality/no-unknown-returns": "off",
    "quality/no-unknown-type-aliases": "off",
    "quality/no-unsafe-dictionary-type": "off",
    "quality/no-widen-then-assert": "off",

    // === Argos policy (spec decisions D1, D2, D4) ===
    "@nkzw/no-instanceof": "off",
    "no-console": "off",
    "react/exhaustive-deps": "off",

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
