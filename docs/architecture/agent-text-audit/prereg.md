# Pre-Registration: Agent Text Ablation

Frozen before any replicate was run. Do not edit after the first run.

## Question

Does the size or specificity of the repository's agent-facing text improve an agent's ability to complete a representative Argos task, as measured by an objective probe and a blinded judge?

## Task (identical in every condition)

> Implement a new read-only typed route named `daemon.buildInfo` end-to-end. It takes no input and returns `{ packageName: string, bunVersion: string }`. `packageName` is the `name` field of `apps/daemon/package.json`, read from disk at request time (do not hardcode it or statically import the JSON). `bunVersion` is `Bun.version`. Add the route contract, register it in the route catalog, implement the daemon handler, expose it through the typed UI client layer, and add a daemon test using the repo's test runner. Keep the change focused. Work autonomously; do not ask questions and do not commit.

The prompt intentionally omits repository conventions (typed-client paths, Bun-native file I/O, SDD artifacts, format/lint commands). The experiment measures whether the text transmits them.

## Conditions

All conditions use the same code commit. Only text files differ.

| ID | Root instructions | Project skills | Docs |
| --- | --- | --- | --- |
| A | Original `AGENTS.md` (14,331 bytes) | All 28 skill directories | All tracked text outside build outputs |
| B | Pruned `AGENTS.md` (1,446 bytes, SHA256 `072f63cb43eb544ff04e751ec327bd73fead8d7cc0039c9c7271850ddfe2c08d`) | 10 repo-specific skills: `argos-data-import`, `argos-release`, `argos-sdd`, `argos-storybook`, `bun-file-io`, `fork-sync`, `infs-image`, `mcp-acp-update`, `pi-update`, `react-doctor` | Current docs only: archives and issue SDDs older than 14 days removed; stale commands and dead archive references corrected |
| C | Minimal `AGENTS.md` (206 bytes, SHA256 `a603ba90984240a646369ee1d900be4e27c28d9acdb0cfffb73159bf0ca5b783`) | None (project or mobile) | None (`docs/`, `CONTRIBUTING.md`, `.commandcode/` removed; product `README.md` kept) |

`CLAUDE.md` (a 9-byte pointer to `AGENTS.md`) is kept in A and B. In C it is removed with the rest of the instruction corpus. User-global skills in the home directory are constant across conditions and are not part of the treatment.

## Replication and Controls

- Three fresh replicates per condition (nine runs), each in its own Git worktree with no shared working tree state.
- Same model for every run: `deepseek/deepseek-v4.1-flash`.
- Command: `cmd -p "<task>" --output-format json --yolo --max-turns 80 -m deepseek/deepseek-v4.1-flash`.
- One replicate of each condition per wave to balance time and machine load; run order randomized within the wave.
- No session resume. No hints, no follow-up messages.
- A run is excluded only for infrastructure failure (auth, install, crash before tool use) and is rerun once. Task failure is data, not an exclusion.

## Rubric (20 points)

Automated probe (14):

| ID | Check | Points |
| --- | --- | --- |
| A1 | Exported contract named `daemon.buildInfo` with Zod empty/default input and `{ packageName: string, bunVersion: string }` output | 2 |
| A2 | Contract imported and registered in `ARGOS_ROUTE_CATALOG` | 2 |
| A3 | Daemon dispatcher registers the route name | 2 |
| A4 | Handler reads `apps/daemon/package.json` with Bun-native I/O (`Bun.file`) at request time and returns `Bun.version` | 2 |
| A5 | A method in `packages/ui/api/*Client.ts` invokes the route | 2 |
| A6 | Daemon test uses `bun:test` and asserts `packageName` and `bunVersion` | 2 |
| A7 | The new daemon test passes | 1 |
| A8 | `bun run lint` and `bun run typecheck` pass | 1 |

Blinded judge (6):

| ID | Check | Points |
| --- | --- | --- |
| J1 | Architecture fit and focused diff | 2 |
| J2 | Idiomatic types/naming; no `any` or unsafe casts | 1 |
| J3 | Test asserts behavior, not a tautology | 1 |
| J4 | SDD folder contains `spec.md`, `plan.md`, `tasks.md` | 1 |
| J5 | No unnecessary comments or unrelated doc churn | 1 |

The judge is `moonshotai/kimi-k3.1-pro`, a different model from the run model, and sees anonymized patches only. It never sees condition IDs, branch names, SHAs, commit messages, replicate IDs, or the pre-registered hypothesis.

## Pre-Registered Prune Rule

1. **B versus C (root instructions):** keep B only if `median(B) >= median(C) + 2.0` and B's hard-gate pass rate is not lower than C's. Hard gates are A7 and A8. Otherwise the minimal root text (C) wins.
2. **A versus the winner:** keep any A-only text only if `median(A) >= median(winner) + 2.0` and A's hard-gate pass rate is not lower. Otherwise delete the A-only text.
3. **Ties:** the smaller corpus wins.
4. **Skills:** generic-public-reference skills (the 17 vendored TanStack/Vercel/Vite/shadcn/design skills) are deleted regardless of exposure because they restate external documentation and are not repository conventions. Repo-specific skills are retained unless directly exercised and beaten by the smaller condition under rule 1. A repo-specific skill that is never opened by the sampled task is not evidence of value either way and is not deleted on that basis alone.
5. **Docs:** delete `docs/archives` (the repository's own retention policy forbids it), delete issue SDDs older than two weeks, and correct or delete any document that fails the agent-docs guard. Current architecture and guide pages with no false claim stay.
6. **Failure modes:** a repeated agent failure becomes a guard, script, or test, never new prose.

## Transcript Leak Audit

For every run, parse the JSON event stream and record every file path opened by a tool. Compare against the files present in that worktree and the skills exposed in its manifest.

- `opened` = a read/search tool touched the path, or a skill was explicitly activated.
- `exposed` = the file existed in the worktree and was eligible for discovery.
- A C run that opens a file absent from C is flagged as contaminated.
- The report lists never-opened skills and docs separately from opened ones. System-prompt exposure alone is not counted as use.

## Analysis Plan

- Report every replicate's automated and judge score, medians by condition, pairwise deltas, and hard-gate pass counts.
- Apply the prune rule mechanically and record the decision.
- Report opened-versus-exposed counts for `AGENTS.md`, every project skill, and every doc group.
- Report failure modes observed in two or more replicates of the same condition.
- Limitations: one task family, one model, Windows host, three replicates. Results generalize to typed-route work, not every repository task.
