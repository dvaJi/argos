# Agent decision tool — plan

Follow the established agent-source tool pattern: definition module + daemon runtime + dispatch in the daemon's
`callTool`/`listTools` ports (see `manualTool.ts` / `daemonManualRuntime.ts` / `daemonMemoryRuntime.ts`).

1. `apps/daemon/src/host/decideTool.ts` — pure module: tool definition (`argos-decisions` server), zod input
   schema with per-type criteria validation (noul/choice/score, 1-8 questions, 20k-char state), and a compact
   answer formatter that renders probabilities, refusals, and usage.
2. `apps/daemon/src/host/daemonDecisionsRuntime.ts` — `DaemonDecisionsRuntime`: resolves session → agent →
   `decisionModel` → provider (enabled, API key, real openrouter.ai host), calls the backend-core decisions
   client, returns formatted text. Config problems throw; input problems return text.
3. Wire into `apps/daemon/src/index.ts`: list the tool for sessions whose agent has a decision model (in
   `listTools`), dispatch calls in `callTool` before the approved-MCP fallback.
4. UI: in `ArgosAgentsSettings.tsx` Behavior tab, show the Decision model picker unconditionally; keep the
   auto-approval-specific warning gated on the toggle; refresh the note.
5. Tests: `apps/daemon/test/daemonDecisionsRuntime.test.ts` — schema validation, config errors, happy path with
   an injected `fetchImpl` (asserts model/state/questions on the wire), refusal formatting, cap rules.
6. `bun run format`, `bun run check`, daemon tests green; PR with this SDD folder.

Risks: the Decisions API is alpha — parsing stays inside backend-core, which already hand-validates responses;
choice questions need ≥2 options so the API's option-id echo stays unambiguous.
