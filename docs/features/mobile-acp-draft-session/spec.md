# ACP model and mode chips before the first message (mobile)

## Problem

An ACP agent (Claude Code, Codex, Command Code…) only exposes its config options — model, mode —
once a session is running at `session/new`, which needs a folder. The phone created the
conversation on the first message (`sessions.create`), so a new ACP chat showed no model or mode
chip until after that message. The desktop has neither gap: `NewThreadPage` creates a draft ACP
session as soon as an agent and a project folder are picked (`sessions.ensureAcpDraft` →
`prepareAcpSession`), and the thread is submitted into it.

`docs/issues/acp-new-chat-project-dir` fixed the folder half (the draft's workdir is now also read
from the conversation's `projectDir`), which made this follow-up cheap.

## Desired behaviour

For a new chat with an ACP agent **and a project folder**:

1. The phone starts a draft ACP session through `sessions.ensureAcpDraft { agentId, projectDir }`
   as soon as both are known, and again when either changes.
2. The model chip and mode chip read that draft, so they are usable before the first message.
3. The first message runs in the draft instead of creating a session; `chat.sendMessage` activates
   it (`activateDraftSession`) exactly like the desktop's first turn.
4. Whenever the draft cannot be started (agent not installed, waiting for a login) the chat behaves
   as before: no chips, and a session created on the first message.

## Non-goals

- No project folder picked → no draft (the daemon requires one), so the chips still appear only
  after the first message. Same as the desktop's welcome state.
- Not adopting the desktop's draft *cleanup* (dropping a draft when its agent or folder changes
  away): the daemon reuses drafts per agent+folder, so a left-behind draft is picked up by the
  next new chat.
- Model and workspace-mode defaults for new chats in a project stay out of scope.

## Constraints

- Mobile code only: `sessions.ensureAcpDraft` already exists on the daemon and is registered in the
  route catalog, so no contract change.
- `apps/mobile` is outside the bun workspace; its own `bun test src` and `bun run typecheck` are the
  gates, plus the repo's root `format`/`lint`.
- No device on the development machine: verified by unit tests and type checking only.

## Review acceptance criteria
Each mobile composer owns its draft. Agent and folder changes isolate picker state. Late requests are discarded, reconnect retries failed preparation, and a sent chat is shown as open.
