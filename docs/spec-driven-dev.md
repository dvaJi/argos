# Specification-Driven Development for Argos

## Rule

Every non-release change starts with a small spec, a plan, and an ordered task list. The spec defines the user need, acceptance criteria, constraints, and non-goals before implementation choices are made.

## Required Artifacts

Create one kebab-case folder per goal:

- `docs/features/<goal>/` — new capabilities, integrations, user-visible behavior, tools
- `docs/issues/<goal>/` — bugs, regressions, failing tests, CI failures, reliability issues
- `docs/architecture/<goal>/` — refactors, migrations, dependency boundaries, shared contracts, runtime design

Each folder contains:

- `spec.md` — user need, acceptance criteria, constraints, non-goals, open questions
- `plan.md` — approach, affected interfaces, data flow, compatibility, test strategy
- `tasks.md` — ordered tasks that map to commits or review slices

If a change is tiny, keep all three files short. Resolve every `[NEEDS CLARIFICATION]` marker before implementation.

Release metadata is exempt: version bumps, `CHANGELOG.md`, release branches, tags, and release PR preparation follow `docs/release-flow.md` without an SDD folder.

## Workflow

1. Inspect the current code and docs.
2. Classify the goal and create or update the three artifacts.
3. Implement against existing Argos boundaries:
   - typed route contracts in `packages/shared-contracts/src/routes/`
   - `ARGOS_ROUTE_CATALOG` registration
   - handlers in `apps/desktop/src/main/routes/` or `apps/daemon/src/dispatch/`
   - typed clients in `packages/ui/api/`
   - Bun-native file I/O in daemon code
4. Update `tasks.md` as work lands.
5. Run `bun run format`, `bun run check` (lint plus typecheck), and the relevant tests.

## Quality Principles

- Specification first, with measurable acceptance criteria.
- Architectural consistency over novelty.
- Minimal complexity; build the first increment, not a hypothetical platform.
- Treat stored data, config, and external APIs as contracts; document migrations.
- Test critical paths with the repository's runner: `bun:test` for the daemon, Vitest for desktop and UI.

## Retention

Active goals only. When a goal ships, fold its durable maintenance facts into `README.md`, `ARCHITECTURE.md`, `FLOWS.md`, `architecture/*.md`, or `guides/*.md`, then delete the goal folder. Delete stale folders that only describe removed code, abandoned ideas, old branch plans, or one-off fixes. There is no archive directory; recover history from Git.
