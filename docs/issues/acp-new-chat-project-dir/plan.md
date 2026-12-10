# Plan — ACP new chat ignores the project folder

## Change

Add `AcpProviderExecutionPort.resolveTurnWorkdir(record, session)`:

```ts
const recordWorkdir = record?.workdir?.trim();
if (recordWorkdir) return recordWorkdir;
const projectDir = session.projectDir?.trim();
return projectDir || undefined;
```

`sendMessage` resolves the workdir once and reuses it for the undo snapshot
(`turnSnapshots.beginTurn`) and for `runTurn` → `AcpRuntime.runPromptTurn` →
`AcpSessionManager.getOrCreateSession`, which passes it to `session/new` / `session/load` /
`session/resume` as `cwd`.

## Why the daemon, not the phone

`session.projectDir` is already persisted by `sessions.create`, and the precedence rule is a
property of ACP sessions in general (the desktop relies on the record only because its draft flow
pre-populates it). Fixing it in the port also covers sessions created by any other client and
sessions whose record is gone after a daemon restart.

## Verification

- New unit tests in `apps/daemon/test/acpProviderExecution.test.ts` (`resolveTurnWorkdir`):
  record wins, `projectDir` fallback, `undefined` when neither exists.
- `cd apps/daemon && bun test` and `bun check`.
- Manual: pair the phone, open a project → *New chat in this project* with a Command Code agent,
  ask for a file path; the agent must report the project folder. Not run in CI (needs a device).
