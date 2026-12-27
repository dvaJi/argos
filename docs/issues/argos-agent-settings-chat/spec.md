# Create and edit Argos agents through a settings-aware chat

## User need

Argos agents have a long, powerful configuration form (models, permissions, memory, MCP servers, tools,
orchestration, prompts, project paths, subagents), but users do not always know what is available. A chat embedded
in the Argos agents settings screen should let users describe the agent they want or the change they want, review a
concrete diff-like proposal, and apply it without blindly saving.

## Acceptance criteria

- The Argos agents screen can open a chat panel in **create** mode (from the sidebar) and **edit** mode (from an
  existing agent header) without leaving the screen.
- The assistant is given the full Argos agent settings reference plus the current agent definition and the live
  catalogs for models, MCP servers, tools, agents (subagent targets), and prompt templates.
- The assistant can return a complete agent definition covering name, description, avatar, model presets, permission
  mode/auto-approval/decision model, memory, MCP allowlist, disabled tools, orchestration, system prompt, project path,
  compaction, and subagent slots.
- The response is parsed and sanitized against the live catalog: unknown models/tools/MCP servers/subagent targets
  are dropped, compaction values are clamped, and omitted edit fields keep their current values.
- A proposal is displayed with a diff-like review grouped by setting (removed lines in red, added lines in green),
  and nothing is applied until the user clicks **Apply to form** / **Create agent**.
- Applying an edit updates the existing form draft (keeping the normal Save/Discard flow); applying a creation creates
  the agent and selects it in the screen.
- Triggers are documented as separate Settings → Triggers configuration, not part of the agent definition.
- Chat requests run through the daemon using the selected/current chat model (falling back to the app default model).

## Non-goals

- Creating or editing triggers from this chat.
- Streaming token-by-token chat responses.
- Persisting chat transcripts across page reloads.
