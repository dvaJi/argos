# CI fix flow E2E probe — plan

Add `scripts/ci-fix-e2e-probe.ts` with broken formatting plus this SDD folder so `format:check` fails. Let the
live CI fix trigger handle the failure; close the PR afterwards.
