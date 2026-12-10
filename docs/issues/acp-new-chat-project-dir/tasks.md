# Tasks — ACP new chat ignores the project folder

- [x] Reproduce the path: mobile `sessions.create { providerId: "acp", projectDir }` →
      `chat.sendMessage` → `AcpProviderExecutionPort.sendMessage` → `record?.workdir` is `undefined`.
- [x] Trace the desktop equivalent (`sessions.ensureAcpDraft` → `prepareAcpSession` → record exists).
- [x] Add `resolveTurnWorkdir` (record → `projectDir` → `undefined`) in
      `apps/daemon/src/host/acp-provider-execution.ts`.
- [x] Use the resolved workdir for the undo snapshot and `runTurn`.
- [x] Unit tests for the precedence rules.
- [x] `cd apps/daemon && bun test` (acp suites) and `bun check`.
- [ ] Device check on the phone with a Command Code agent (needs a paired daemon + device).
- [ ] Follow-up (separate spec): mobile creates `sessions.ensureAcpDraft` for ACP agents so model
      and mode chips work before the first message.
