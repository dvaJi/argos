# CI fix flow E2E probe

## User need

A deliberate, harmless CI failure (bad formatting) to exercise the `Argos CI fix` trigger end to end: real GitHub
delivery, guards, decision model, fix push, and a green re-run. Scratch PR, closed after the test.

## Acceptance criteria

- `format:check` fails on this PR; the CI fix run pushes a reformat and CI turns green.
- The run posts exactly one fix comment with the SHA marker; no loops.

## Constraints

- The probe file and this folder are scratch and safe to delete.
