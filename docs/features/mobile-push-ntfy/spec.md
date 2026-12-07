# Mobile push notifications through ntfy

## User need

Argos mobile only learns about a chat while it is open and connected. Agents often stop to ask for permission or
finish long turns while the phone is in a pocket, and the user only finds out by opening the app. Desktop
notifications come from desktop hooks, so a headless daemon (mini PC) sends nothing.

## Goal

The daemon sends push notifications through [ntfy](https://ntfy.sh). It publishes to a private topic, and the ntfy app
on the phone (subscribed to that topic) shows the alerts, also when Argos mobile is closed. Tapping one opens the chat
in Argos mobile.

## Behaviour

- Settings live on the daemon (`pushNotifications` config key): `enabled` (off by default), `server` (default
  `https://ntfy.sh`), `topic` (`argos-` plus 32 random hex characters, generated once), optional access `token`, and
  per-event switches.
- Events:
  - **Needs you**: a stream snapshot has a pending permission, question or form (`tool_call_permission`,
    `question_request`, `elicitation_request`) not pushed before. Priority 4.
  - **Finished**: `sessions.status.changed` to `done` with reason `generation-completed` (finished while not open on the
    desktop; `idle` means someone was watching). Priority 3.
  - **Failed**: status `error` (failed, interrupted by a restart, or sign-in needed). Priority 4.
  - **Scheduled tasks**: `scheduledTasks.notification` (a task's notify action).
- Subagent and draft chats never notify. The title is the chat title.
- Messages use ntfy's JSON publish API (UTF-8 safe) with `click: argos://chat/<id>`; the token is sent as
  `Authorization: Bearer`. Requests time out after 10 s; failures are logged and never affect the turn.
- Routes: `push.getSettings` (the token is never returned, only `hasToken`), `push.setSettings` (partial patch; `token:
  null` clears it), `push.sendTest` (works while disabled, to check the setup first).
- Mobile: Connection → **Set up notifications** opens a screen with the on/off switch, setup steps (get ntfy, subscribe
  via an `ntfy://` link, send a test), copy topic, event switches, and server/token fields. The app handles
  `argos://chat/<id>` links (`VIEW` intent filter) and opens that chat.

## Out of scope

- Firebase/APNs push and an Argos-owned notification service.
- Per-chat mute, quiet hours, and notification grouping.
- Hiding the content from a public ntfy server (titles are visible to anyone with the topic name; use a self-hosted
  server with a token for private content).
