# Agent decision tool — tasks

- [x] Add `decideTool.ts` (definition, zod schema, per-type criteria checks, answer formatter).
- [x] Add `DaemonDecisionsRuntime` (config resolution, provider checks, decisions call, text response).
- [x] List and dispatch the tool in the daemon `listTools`/`callTool` ports.
- [x] Show the Decision model picker always in the Behavior tab; update the note.
- [x] Add `daemonDecisionsRuntime.test.ts` covering schema, errors, wire format, refusal.
- [x] `bun run format` + `bun run check` + daemon tests green.
