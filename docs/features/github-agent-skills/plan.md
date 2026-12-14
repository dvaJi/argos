# GitHub agent skills — plan

- Add the three skills under `.agents/skills/`, with the repository's `argos-` prefix and `agents/openai.yaml`.
- Add them to `scripts/agent-docs-guard.mjs`, so stale commands in them fail the check.
- Add `docs/guides/github-agents.md` and link it from `docs/README.md`.

Test: check the guide's filters and prompts with the daemon's `matchesWhen` and `renderTemplate`, check the skills' commands
with its `decideToolCall` (none may ask for approval), and follow triage by hand on a past issue (#160).
