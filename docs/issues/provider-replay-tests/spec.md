# Provider replay tests (orchestrator phase 6)

## User need

Provider tests drove single private methods with stubbed repositories. Nothing checked a
whole turn end to end: the worker events, the persisted messages, the published events,
the status writes and the queue drain together. Bugs that show up only across those
pieces were invisible to tests.

## Acceptance criteria

- Scripted Pi worker event streams live in `apps/daemon/test/fixtures/replay/*.ndjson`,
  one `PiWorkerEvent` per line.
  - They are written by hand from the worker protocol, not recorded from a live model.
    The fixture README says so.
  - A `{"type":"__pause"}` line stops the script until the test resumes it.
- `apps/daemon/test/providerReplay.test.ts` replays the scripts through the real
  `PiProviderExecutionPort`, `TurnCoordinator` and in-memory `BunSessionRepository`. Only
  the worker process is faked. It covers:
  - a streamed text turn: persisted blocks, `generating → done`, stream lifecycle order;
  - tool calls with streamed output;
  - a failed turn: it keeps its partial reply, ends in `error`, and does not drain the queue;
  - a message queued mid-turn drains into the next turn;
  - STOP: no drain, and a late event after the turn ended does not change the saved reply;
  - a permission prompt: `argos_session_wait` reports `needs_user_action`, the answer
    reaches the worker, and the next wait reports `done`.
- Bugs these tests found, now fixed:
  - **Pi prompts were saved on the 1s throttle**, both when they appeared and when they
    were answered. For up to a second, a reload, a second client or a wait saw a prompt
    that was missing, or still pending after the user had answered it. Prompt changes
    now save immediately (`publishPromptChange`).
  - **`argos_session_wait` reacted only on its 2s poll.** The settle publishes the status
    before it drops the busy reservation. The wait now re-checks on a macrotask after
    each event.

## Out of scope

- ACP replay. The ACP port talks JSON-RPC to a child process; its existing tests cover
  the update mapping.
