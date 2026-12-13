# Trigger sessions

## User need

A trigger that creates a session per event must run. It did not:

- The session was stored without a provider or model, so the turn failed with `Provider not found`.
- Triggers could not choose a folder, so a GitHub trigger could not work on its repository, and ACP agents had none.
- `outside` trust promises read-only tools, but only the Argos (Pi) agent enforced it. An ACP agent ran unrestricted.

## Acceptance criteria

- A new trigger session uses the agent's default model, then the app's default. Without either, the trigger shows why.
- A trigger can set a project folder, and a base branch that gives each event its own git worktree.
- An ACP agent never runs a restricted session. An `outside` event for one fails with a clear error and does not
  restrict the user's bound session.
- Triggers saved before this change keep working; both new fields default to null.
- The GitHub recipe does not gate full tools on a label that anyone can add.

## Constraints

- ACP agents run their own tools and decide when to ask for permission, so refusing is the only honest enforcement.

## Non-goals

- Posting replies to GitHub from read-only runs.
- Removing worktrees automatically.
- Editing a saved trigger in Settings.
