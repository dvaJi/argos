# Agent Text Audit

## Goal

Reduce the repository's agent-facing text to rules that automated checks cannot enforce. Replace enforceable prose with guards, scripts, and tests, then measure the remaining text with a blinded ablation.

## Scope

In scope:

- `AGENTS.md`, `CLAUDE.md`, root `README.md`, `CONTRIBUTING.md`
- `.agents/skills/**` and `.commandcode/**` (project skills, taste)
- Cursor/Windsurf/Copilot rule files (none were found; recorded as absent)
- `docs/**` instructions, architecture notes, guides, and SDD records
- `distro/**` developer instructions and `apps/mobile/AGENTS.md`

Out of scope:

- User-global skills under the home directory
- `node_modules`, build outputs, generated baselines, `CHANGELOG.md` history
- Historical Git commits

## Requirements

1. Every agent-facing file is inventoried with byte size and a classification: restates code/types, mechanically enforceable, or irreducible judgment.
2. Enforceable rules move into executable checks before their prose is removed.
3. The root instruction file is budgeted and guarded.
4. Remaining text is evaluated with a pre-registered, blinded ablation: three conditions, three isolated replicates, objective probe, separate judge.
5. Failing text is deleted. Recurring failure modes become guards or tests, never new prose.

## Acceptance Criteria

- `bun run lint:agent-docs`, `bun run lint:repo-hygiene`, and `bun run lint:daemon-tests` pass on the final tree.
- `AGENTS.md` is at most 4096 bytes.
- `docs/archives` no longer exists.
- No agent-facing file contains pnpm/npm/yarn commands, archive destinations, the nonexistent fff tools, or pnpm lockfile references.
- The ablation report contains the pre-registered rule, raw replicate scores, transcript-open counts, and deletion decisions.

## Non-Goals

- Deleting current architecture or product documentation that has no false claim.
- Rewriting user-global skills.
- Measuring text that the sampled task cannot trigger (release, MCP/ACP upgrades, mobile).
