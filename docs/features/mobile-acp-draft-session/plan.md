# Plan — ACP model and mode chips before the first message (mobile)

## Shape

```
src/lib/acpDraft.ts          ensureAcpDraft(client, agentId, projectDir) → draft | null
src/lib/useArgosChat.ts      starts the draft for a new ACP chat, sends the first turn into it,
                             exposes `chatSessionId` (open chat, else its draft)
src/screens/Chat.tsx         chips + Model screen read `chatSessionId`; passes `draft` to Model
src/screens/Model.tsx        a draft pick calls sessions.setAcpSessionConfigOption, but pops back
                             with `sessionId: null` so the chat still counts as new
```

## Why a draft, not `sessions.create`

`sessions.create` never starts the agent: the ACP process is launched lazily by the first turn, and
`getAcpSessionConfigOptions` has no in-memory session to read before that. `sessions.ensureAcpDraft`
also runs `prepareAcpSession`, which starts the process in the folder and populates the record the
chips read. It is the same route the desktop uses, so both clients share one code path.

## Decisions

- **Draft keyed by agent + folder.** The hook keeps the current key in a ref and drops a late result
  for a key the user already replaced; the daemon itself reuses a draft per agent+folder
  for desktop. Mobile requests isolated allocation and keeps its current draft in the composer.
- **Draft id is not the chat's id.** `useArgosChat` keeps `sessionId` null until a message is sent,
  so `isNew` (agent picker, "For this new chat" subtitle) survives a trip to the Model screen. The
  Model screen therefore pops back with `sessionId: null` when it was opened for a draft, and
  `chatSessionId` gives the chips an id to read either way.
- **Failure is silent.** `ensureAcpDraft` returns null on any error: losing the chips must never
  block a new chat.
- **The first turn claims the draft.** `startTurn` takes the draft id when there is no session yet;
  the daemon's `sendMessage` promotes the draft (`is_draft = 0`, titled from the message).

## Verification

- `cd apps/mobile && bun test src` — new `src/lib/acpDraft.test.ts` (request shape, null session,
  failed start) plus the existing suites.
- `cd apps/mobile && bun run typecheck`.
- `bun run format`, `bun run lint` at the repo root.
- Device check still needed: pair a phone, pick a project, pick an ACP agent, confirm the model and
  mode chips appear before typing, and that the first message lands in the same session.

## Review changes
Add opt-in fresh draft allocation with a server acknowledgement. Guard asynchronous reads and scope option state by session ID. Preserve desktop draft reuse and allow sending without chips on older daemons.
