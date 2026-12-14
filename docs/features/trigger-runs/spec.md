# Trigger runs

## User need

A busy webhook starts one agent per event with no limit, so ten labelled issues mean ten agents at once. There is also
no place to see what triggers did: a trigger only remembers its last run and last error.

## Acceptance criteria

- A trigger can limit how many runs are active at once. Events over the limit wait and start on their own, oldest first.
- Waiting events survive a daemon restart.
- A run keeps its place until its agent finishes, fails, or is stopped, including while it waits for an answer.
- A **Triggers** page lists running, waiting and recent runs with their status, and updates by itself.
- From there the user can open a run's chat, stop a run, remove a waiting one, or clear the queue.
- Triggers saved before this change keep starting every event at once.

## Constraints

- An event runs with the trust, agent and folder the trigger had when it arrived. Loosening a trigger later must not
  give full tools to events already waiting.
- Runs in one bound chat share its history, so they always go one at a time.
- A full queue refuses events instead of growing forever, and tells the webhook's caller.

## Non-goals

- A limit across all triggers.
- Priorities, retries, and editing the rest of a saved trigger.
- The run list on mobile.
