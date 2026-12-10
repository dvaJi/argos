# ACP new chat ignores the project folder (mobile)

## Symptom

Starting a chat from a project in the mobile app with an ACP agent (Command Code, Claude Code,
Codex, …) runs the first turn in the daemon's home directory instead of the project folder.

## Root cause

`AcpProviderExecutionPort.sendMessage` derived the turn workdir from the **in-memory** ACP session
record only:

```ts
const record = await this.getSessionRecord(sessionId);
void this.runTurn(..., record?.workdir);
```

`AcpSessionManager.resolveWorkdir(undefined)` then falls back to `$HOME`. The desktop never hits
this because `NewThreadPage` creates a draft ACP session through `sessions.ensureAcpDraft`, which
runs `prepareAcpSession(sessionId, agentId, projectDir)` and therefore populates the in-memory
record before the first message.

The mobile app creates the conversation directly with
`sessions.create { agentId, providerId: "acp", modelId, projectDir }`. The row stores
`project_dir`, but no ACP session record exists yet, so the workdir was lost.

The same gap affected any conversation whose ACP record is empty after a daemon restart.

## Expected behaviour

An ACP conversation runs every turn in its project folder, in this order of precedence:

1. the live ACP session record's workdir (explicit `setAcpWorkdir` / `prepareAcpSession`),
2. the conversation's persisted `projectDir`,
3. the runtime default workdir (`$HOME`).

## Scope

In scope: daemon workdir resolution for ACP turns; regression test.

Out of scope: mobile adopting `sessions.ensureAcpDraft` for ACP chats (that would also give the
phone model/mode chips before the first message — separate feature), project default model and
workspace-mode inheritance, and ACP session rework.
