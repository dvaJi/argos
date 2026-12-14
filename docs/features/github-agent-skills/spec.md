# GitHub agent skills

## User need

The maintainer wants agents to triage issues, fix approved ones, and review pull requests, started by GitHub webhooks.
Triggers can start the runs; the agents need instructions for this repository.

## Acceptance criteria

- `argos-triage`, `argos-fix` and `argos-review` each cover one job and can be followed without supervision.
- Triage works with only `read`, `grep`, `find` and `ls`.
- Fix and review say when to stop, and never merge, approve, or push to `master`.
- Issue and pull request text is treated as data in the skills and in the trigger prompts.
- A guide gives the filters, prompts, and setup, and says how to reuse the idea in another repository.

## Constraints

- The triggers need the project folder and worktree fields from `docs/issues/trigger-sessions` (#172).
- Skills are instructions, not enforcement. Trust mode, the GitHub account's access, and branch protection are the limits.

## Non-goals

- Posting triage results to GitHub, automatic merging, fix rounds on review findings, reviews of forks.
