# Turn coordinator (orchestrator phase 2)

## User need

The Pi and ACP provider ports each carry their own copy of the turn lifecycle:
- a busy reservation (`startingTurns`);
- generation status writes and `sessions.status.changed` publishes;
- the pending-input drain on settle (`turnSettledHandler`);
- the one-shot drain suppression after STOP or steer (`drainSuppressedSessions`).

The copies drift, and the state is keyed by session rather than by turn, which causes bugs:

- After an ACP steer gives up waiting (4s) for the interrupted turn, the steer turn starts.
  When the old turn finally settles, it writes `done`/`idle` and may drain the queue while the
  steer turn is still running.
- Drain suppression is a per-session flag. A stale flag can swallow the drain of a later turn,
  which is why every send clears it defensively.
- Turn-affecting calls for one session are not serialized. A STOP that arrives while a send is
  still starting (worker spawn, snapshot) finds no turn and is ignored, and the turn then runs.
- The composite port routes by `providerId === "acp"` in every method.

## Goal

Introduce one `TurnCoordinator` that owns the turn lifecycle for both providers, with turn-scoped
state, guarded transitions and a per-session lock. The ports become drivers that report
progress to it. There is no change to the client contract, the session status values or the
database schema.

## Acceptance criteria

1. `TurnCoordinator.begin(sessionId)` reserves a turn synchronously and returns a `TurnHandle`
   (`turnId`). It throws `SessionBusyError` while another turn for that session exists.
2. Turn states follow a transition table: `starting → running → settling → (removed)`.
   A start that fails is `abandon`ed from `starting`. Illegal transitions are rejected and
   logged; they never throw into provider event handlers. An idempotent `release` backstop
   frees a turn whose exit path skipped settle, so a session can never stay busy.
3. Guarded writes: status writes, settle and drain only apply when the handle is still the
   session's current turn. A detached or replaced turn settling late does not touch the
   session status or the queue.
4. Drain suppression is stored on the turn (STOP, steer) and dies with it.
5. Settle writes `done` (or `idle` when the session is open), or `error` for a failed turn. It
   publishes the status change, removes the turn, and only then runs the settled handler (the
   queue drain). The drain runs only after a successful turn, as before.
6. The composite port runs send, steer, cancel and tool-interaction responses for a session one
   at a time (keyed lock). STOP during a starting send now cancels that turn.
7. Provider routing goes through a driver registry with capabilities (`compact`), not through
   provider-id checks in each method.
8. Existing behavior and tests keep passing: the queue drain, STOP suppression, steer, mobile and
   desktop status.

## Constraints

- No schema migration. The durable `turn_id` column and restart recovery belong to phase 4.
- Ports keep working without an injected coordinator (tests construct them directly).

## Non-goals

- Sequenced/delta streaming and command receipts (phase 3), the durable effects outbox (phase 4).
- A `waiting_input` state. Nothing reads it yet, and a counter would drift across Pi's many
  interaction-clearing paths; add it with phase 3's `turn.state` events.

## Open questions

None.
