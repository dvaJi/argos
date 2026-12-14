# Agent decision tool — tasks

- [ ] Add `decideTool.ts` (definition, zod schema, per-type criteria checks, answer formatter).
- [ ] Add `DaemonDecisionsRuntime` (config resolution, provider checks, decisions call, text response).
- [ ] List and dispatch the tool in the daemon `listTools`/`callTool` ports.
- [ ] Show the Decision model picker always in the Behavior tab; update the note.
- [ ] Add `daemonDecisionsRuntime.test.ts` covering schema, errors, wire format, refusal.
- [ ] `bun run format` + `bun run check` + daemon tests green.
