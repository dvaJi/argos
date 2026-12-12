# Chat title generation

## User need

A new chat is named after the first 80 characters of its first message, which is hard to
recognize later. The only automatic title generator is in the desktop's `AgentSessionPresenter`.
It renames that presenter's own in-memory sessions, while `sessions.create` and `sessions.rename`
run in the daemon, so neither desktop nor mobile gets real titles.

## Goal

The daemon names every new chat with a short generated title, so all clients show the same one.

## Acceptance criteria

1. The first message of a chat sets a provisional title at once. A generated title replaces it
   without waiting for the reply.
2. It works for Argos and ACP agents, however the chat was started (desktop, mobile, scheduled
   task, trigger, orchestrator).
3. A title chosen by the user, an orchestrator or a fork is never replaced, including one set
   while the title is being generated.
4. Models are tried in order: the agent's assistant model, the chat's own model (Argos agents
   only), the agent's default model, the app's default model.
5. An ACP chat without a usable model takes the title its agent reports (`session_info_update`).
6. When nothing produces a title the provisional one stays, and the turn is not affected.
7. Open desktop and mobile chats show the new title during the first turn.

## Constraints

- No database or route contract change.
- The first message of an ACP chat is sent to the configured Argos model provider, if there is one.

## Non-goals

- A "regenerate title" action, custom title instructions, or renaming a chat as it evolves.
- Titles for chats that already exist.
- Resuming a generation that a daemon restart interrupted.

## Open questions

None.
