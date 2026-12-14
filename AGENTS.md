# Repository Guidelines

- Use Bun only; never use pnpm, npm, or yarn.
- Prefer Bun over Node for the toolchain: when `bun` is available on the machine, run scripts, tests, and one-off commands with `bun` and package binaries with `bun x` (not `npx`). Fall back to `node` only when Bun is not installed.
- Follow existing package, type, and test patterns.
- Run `bun run format` and `bun run check` before finishing; keep changes focused.
