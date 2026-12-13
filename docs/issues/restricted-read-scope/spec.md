# Restricted read scope

## User need

An `outside` trigger run gets `read`, `grep`, `find` and `ls`, but with any path the daemon's user can open. Text from a
stranger steers that run, so an issue could have it read a credential, such as the `gh` login file, and quote it in a
reply that the user then posts.

## Acceptance criteria

- A restricted run reads only inside its working folder (the project, or the agent's scratch folder) and the agent's
  installed skills. Anything else is refused with a reason the model can act on.
- The rule holds for every path form Pi accepts: `~`, `@`, `file://`, `..`, absolute paths, and links that lead outside.
- Normal, plan, and manual runs do not change.

## Constraints

- The check must resolve a path the same way the tool does, or the two can disagree.

## Non-goals

- Hiding secrets that are inside the project folder.
- An operating system sandbox. ACP agents run their own tools and are covered by `docs/issues/trigger-sessions` (#172).
