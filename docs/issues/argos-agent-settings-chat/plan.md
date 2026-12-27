# Plan

## Contract and shared logic

- Add `config.chatArgosAgent` to the shared route catalog with input messages, optional current agent definition,
  catalog context, and optional provider/model, returning `{ reply, proposal }`.
- Add missing `permissionAutoApproval` and `decisionModel` fields to `ArgosAgentConfigSchema`.
- Add `packages/shared/src/lib/argosAgentChat.ts`:
  - Types for chat messages, catalog context, definitions, and proposals.
  - `buildArgosAgentChatSystemPrompt` documenting every agent setting, trigger separation, and the JSON response shape.
  - `parseArgosAgentChatResponse` extracting JSON (including fenced responses), falling back to plain text, merging edit
    proposals with current settings, and sanitizing model/MCP/tool/subagent IDs plus numeric ranges.

## Daemon and desktop bridge

- Handle `config.chatArgosAgent` in the daemon dispatcher before generic config dispatch: resolve the model from the
  request, current agent default, or app default, call `providerExecutionPort.generateCompletion`, and parse/sanitize
  the result.
- Forward the route from the Electron main kernel to the daemon, and expose `chatArgosAgent` on the UI ConfigClient.

## UI

- Add `packages/ui/src/lib/argosAgentChat.ts` for form/definition conversion, chat model resolution, and grouped
  line-based proposal diffs.
- Add `ArgosAgentChatPanel` with messages, catalog loading (MCP servers/prompt templates), composer, proposal cards with
  red/green diff lines, and Apply/Create actions.
- Wire create/edit chat buttons into `ArgosAgentsSettings`: edits apply to the current form draft; creations call
  `createArgosAgent` and select the new agent.

## Tests

- Shared parser/prompt tests.
- UI diff and settings-page chat create/edit flow tests.
- Daemon dispatcher route test with a stubbed completion port.
