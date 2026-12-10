---
name: argos-sdd
description: Use for any Argos code, configuration, documentation, feature, issue fix, refactor, or architecture change before implementation. This skill enforces the project SDD workflow: classify the goal, create or update spec.md, plan.md, and tasks.md under docs/features, docs/issues, or docs/architecture, resolve NEEDS CLARIFICATION items, then implement and validate.
---

# Argos SDD

## When To Use

Use this skill before changing Argos source code, configuration, tests, docs, build scripts, release workflows, or project structure.

## Classify The Goal

Create one kebab-case folder per goal:

- New capability, user-visible behavior, integration, or tool: `docs/features/<goal>/`
- Bug, regression, failing test, CI failure, reliability problem, or prompt/runtime issue: `docs/issues/<goal>/`
- Refactor, migration, dependency boundary, shared contract, runtime architecture, or cross-module design: `docs/architecture/<goal>/`

Keep current architecture reference docs such as `docs/architecture/agent-system.md` in place; use subfolders for new architecture targets.

## Required Artifacts

Every active goal folder must contain:

- `spec.md`: user need, goal, acceptance criteria, constraints, non-goals, open questions
- `plan.md`: implementation approach, affected interfaces, data flow, compatibility, test strategy
- `tasks.md`: ordered tasks that can map to commits or review slices

Resolve every `[NEEDS CLARIFICATION]` marker before implementation. If a requested change is tiny, keep the files short and concrete.

## Workflow

1. Inspect the current code and docs first.
2. Pick the target folder from the classification rules.
3. Create or update `spec.md`, `plan.md`, and `tasks.md`.
4. Implement against current Argos boundaries:
   - typed route contracts in `packages/shared-contracts/src/routes/`
   - `ARGOS_ROUTE_CATALOG` registration
   - handlers in `apps/desktop/src/main/routes/` or `apps/daemon/src/dispatch/`
   - typed clients in `packages/ui/api/`
5. Update `tasks.md` as work lands.
6. Run `bun run format` and `bun run check` (lint plus typecheck) before handoff.

## Documentation Hygiene

- Delete completed or stale SDD target folders; Git history keeps the record.
- Delete documents that only describe removed code and have no reusable decision record.
- Update `docs/README.md` when the navigation surface changes.
