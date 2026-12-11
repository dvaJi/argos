# Agent Text Audit Plan

## Phase 1: Inventory

`scripts/agent-text-inventory.mjs` walks tracked text files, records bytes, and classifies groups: root instructions, skills, SDD records, current reference docs, and stale archives. `inventory.csv` is the complete machine-readable list; `inventory.md` summarizes it and classifies every claim in the root instruction file.

## Phase 2: Enforcement Before Deletion

| Rule | Executable check |
| --- | --- |
| Commands and paths in agent docs must be current | `scripts/agent-docs-guard.mjs` |
| No foreign lockfiles, tracked env files, archives, duplicate skills | `scripts/repo-hygiene-guard.mjs` |
| Root instructions stay within budget | `scripts/repo-hygiene-guard.mjs` |
| Daemon tests use the supported bun:test surface | `scripts/daemon-test-guard.mjs` |
| Renderer/main boundaries, Bun file I/O, route catalog imports | existing `architecture-guard` and `route-catalog-drift-guard` |
| Formatting and lint | existing `oxfmt` / `oxlint` / CI |

The new guards run as a separate CI step so they can be verified before the stale prose is removed.

## Phase 3: Blinded Ablation

See `prereg.md`. Three text conditions share one code commit. Three isolated worktrees per condition run the same task with the same model. A probe scores objective acceptance criteria; a separate judge model scores architecture and test quality from anonymized patches. Transcripts are parsed to count which exposed files were actually opened.

## Phase 4: Decision and Cleanup

Apply the pre-registered rule, delete losing text, fix any remaining stale references, and run the full guards plus typecheck. Record raw scores, medians, deltas, failure modes, and the final file inventory in `results.md`.
