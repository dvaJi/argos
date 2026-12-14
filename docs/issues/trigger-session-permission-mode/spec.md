# Trigger session permission mode

## User need

An `owner` trigger "acts as the user", and the Argos agent is configured with `permissionMode: full_access`, but the
session a trigger creates ignored the agent's setting:

- `TriggerRuns.openSession` called `sessionRepository.create` without `permissionMode`, so every trigger session was
  stored as `default` (Auto).
- Auto asks before a file write outside the session's project folder. A run that works in its own worktree (the PR
  comment and PR review recipes) stalls on "needs your answer" the first time it edits a file, so the run waits for a
  human instead of finishing.

## Acceptance criteria

- A new `owner` trigger session inherits the agent's `permissionMode` (`full_access` for the Argos agent as
  configured); an `outside` trigger session stays `default`.
- A trigger run that edits files in a worktree it created outside the project folder completes without a permission
  prompt.
- Triggers saved before this change keep working; the fix applies to sessions created from now on.

## Constraints

- `outside` runs stay `default`: their read-only restriction is checked before the permission mode and must remain
  the first line of defense.

## Non-goals

- Changing how interactive sessions pick their permission mode.
- The permission gate (decision-model auto-approval).
