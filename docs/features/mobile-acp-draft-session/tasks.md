# Tasks — ACP model and mode chips before the first message (mobile)

- [x] `src/lib/acpDraft.ts`: `ensureAcpDraft` over `sessions.ensureAcpDraft`, null on any failure.
- [x] `useArgosChat`: start the draft for a new ACP chat with a folder; drop results for a replaced
      agent/folder key; send the first turn into the draft; expose `chatSessionId`.
- [x] `Chat.tsx`: model chip, mode chip (`useChatExtras`) and the Model screen read `chatSessionId`.
- [x] `Model.tsx` + `routes.ts`: `draft` flag so a draft pick keeps the chat new.
- [x] `src/lib/acpDraft.test.ts` (request shape, empty session, failed start).
- [x] `cd apps/mobile && bun test src` (86 pass) and `bun run typecheck`.
- [x] `apps/mobile/README.md`: model section, route table, known limits.
- [x] Root `bun run format` + `bun run lint`.
- [ ] Device check: chips before the first message, and the first message joins the draft session.
- [ ] Follow-up (separate spec): stop leaking a draft when a new ACP chat is abandoned before the
      first message, if the daemon's per-agent+folder reuse turns out not to be enough.

- [x] Implement isolated mobile drafts and session-scoped picker state.
- [x] Validate allocation and route compatibility with focused tests.
- [ ] Verify the updated PR checks.
