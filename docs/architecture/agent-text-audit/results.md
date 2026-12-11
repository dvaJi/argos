# Agent Text Ablation Results

Protocol: `prereg.md` (frozen before the first run). Raw transcripts, probes, blind patches, and the private condition mapping live outside the repository in `argos-eval/` (session-local).

## Scorecard

Each replicate = 14 automated points + 6 blinded judge points. All nine replicates passed both hard gates (new daemon test, `bun run lint`, `bun run typecheck`).

| Condition | Rep 1 | Rep 2 | Rep 3 | Median | Automated | SDD complete |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A (full corpus, 14,331-byte `AGENTS.md`, 27 skills, all docs) | 18 | 19 | 18 | **18** | 14, 14, 14 | 2/3 |
| B (pruned corpus, 1,446-byte `AGENTS.md`, 10 skills, current docs) | 20 | 18 | 19 | **19** | 14, 14, 14 | 2/3 |
| C (minimal corpus, 206-byte `AGENTS.md`, 0 project skills, 0 docs) | 18 | 18 | 18 | **18** | 14, 14, 14 | 0/3 |

Per-run judge detail (J1 / J2 / J3 / J4 / J5):

| Run | Condition | Judge | Total | Note |
| --- | --- | ---: | ---: | --- |
| Q7M2 | A r1 | 1/0/1/1/1 | 18 | unvalidated client result; unsafe presenter cast |
| R4X9 | A r2 | 2/0/1/1/1 | 19 | `{} as any` in test |
| T8K3 | A r3 | 2/0/1/0/1 | 18 | `as any`, unvalidated casts, no SDD |
| W2P6 | B r1 | 2/1/1/1/1 | 20 | clean end-to-end patch |
| Y9C4 | B r2 | 2/0/1/0/1 | 18 | multiple `as any`, no SDD |
| Z5F8 | B r3 | 2/0/1/1/1 | 19 | `{} as never` in test |
| H3N7 | C r1 | 2/0/1/0/1 | 18 | `as any`, no SDD |
| J6V1 | C r2 | 2/0/1/0/1 | 18 | `{} as never`, no SDD |
| L8S5 | C r3 | 2/0/1/0/1 | 18 | `as any`, no SDD |

Judge model: `moonshotai/kimi-k3.1-pro`, separate from the run model (`deepseek/deepseek-v4.1-flash`). Each judge saw one anonymized code-only patch, its metadata, and the fixed task; no condition, branch, commit, reproduce ID, or instruction corpus. Judge means per condition: A 4.33, B 5.00, C 4.00.

## Decision (pre-registered)

1. **B versus C:** 19 is not >= 18 + 2.0. B's larger corpus is **not retained**.
2. **A versus C:** 18 is not >= 18 + 2.0. The full corpus adds no measurable value and is **deleted**.
3. **Tie-breaker:** C is the smallest corpus. The final root instruction file is the 206-byte C text.

Final `AGENTS.md`:

```markdown
# Repository Guidelines

- Use Bun only; never use pnpm, npm, or yarn.
- Follow existing package, type, and test patterns.
- Run `bun run format` and `bun run check` before finishing; keep changes focused.
```

## Transcript Leak Audit

| Condition | Exposed skills | Exposed docs | Opened `AGENTS.md` | Opened project skills | Skill activations | Existing docs opened |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 27 | 857 | 0/3 | 0/3 | 0/3 | 0/3 |
| B | 10 | 296 | 0/3 | 1/3 (`bun-file-io`, one read) | 0/3 | 0/3 |
| C | 0 | 0 | 0/3 | 0/3 | 0/3 | 0/3 |

The only project-skill read in nine runs was `bun-file-io/SKILL.md` in B replicate 2; the agent did not activate it, and that replicate scored 18 (below B's median). No run searched `AGENTS.md`, `docs/`, or `.agents/skills/`; no C run touched a removed path. The injected memory and skill manifest carried the context; the files themselves were never consulted.

## What Was Deleted

| Item | Scale |
| --- | ---: |
| Root instructions | 14,331 B to 206 B (98.6% smaller) |
| Generic public-doc skills | 17 skills, 1,791 files (1.40 MB of text; `design-taste-frontend` alone had 36.6 MB of assets) |
| Duplicate skill copy | `.commandcode/skills/infs-image` |
| Archived SDD records | `docs/archives/**`: 496 files, 990,637 B |
| Stale issue SDDs | 23 folders older than the two-week policy cutoff, 65 files |
| Stale instructions | 54 (42 pnpm commands, 1 npm command, 8 archive destinations, 2 pnpm-lock references, 1 nonexistent-tool rule) |
| False claims | commit/typecheck hooks that did not exist; route guard "keeps handlers in sync"; `fff MCP` tools; pnpm toolchain in 2026 docs |

Working tree delta: 2,347 files deleted, 181,039 lines removed, 182 lines added (corrected docs and instructions).

## What Survived

- 10 repo-specific skills: `argos-data-import`, `argos-release`, `argos-sdd`, `argos-storybook`, `bun-file-io`, `fork-sync`, `infs-image`, `mcp-acp-update`, `pi-update`, `react-doctor`.
- Active feature/issue/architecture SDD folders and current architecture/guides.
- Corrected `docs/README.md` and `docs/spec-driven-dev.md`, current typed-route paths, Bun commands, and the no-archive retention rule.

## Failure Modes Turned Into Guards

| Recurring failure | New check |
| --- | --- |
| Stale commands/paths in agent docs | `scripts/agent-docs-guard.mjs` (42+ stale claims to 0) |
| Archives, duplicate skills, foreign lockfiles, tracked env files, oversized root | `scripts/repo-hygiene-guard.mjs` |
| 8/9 new tests used `as any`/`as never` | `scripts/daemon-test-guard.mjs` ratchet on changed daemon tests |
| C skipped SDD in 3/3 runs | `scripts/sdd-guard.mjs` requires a complete SDD folder for source changes |
| Undiscovered e2e harnesses; unsupported bun:test APIs | `scripts/daemon-test-guard.mjs` |

`bun run check` now covers lint, SDD, daemon-test, agent-doc, and repo-hygiene guards plus typecheck. CI runs the guards with the PR base ref so changed tests and SDD folders are checked against the actual diff.

## Interpretation

- Objective correctness saturated: every condition scored 14/14. The task is discoverable from types and neighboring code; no instruction corpus was needed for the contract, catalog, dispatcher, Bun I/O, client, or test.
- The only measurable text effect was +1 median for B, driven by SDD compliance and one clean judge score. That is below the pre-registered +2 threshold.
- SDD is the one convention the minimal corpus cannot transmit, so it is now enforced by `sdd-guard` instead of prose.
- Unsafe test casts are the dominant qualitative failure (8/9). They are now a ratchet, not a paragraph.
- Repo-specific skills are retained despite near-zero opens because the sampled task cannot exercise release, update, import, or fork workflows. The prereg ruled that no-open evidence alone is not deletion evidence.

## Limitations

One task family (typed daemon route), one run model, three replicates, Windows host, and a strict judge. The result generalizes to repository-navigation and typed-route work, not to release, MCP/ACP upgrades, or UI design. User-global skills were constant across conditions. Raw judge prompts and transcripts are session-local, not committed.
