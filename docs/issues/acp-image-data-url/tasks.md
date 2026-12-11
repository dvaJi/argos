# Tasks

- [x] 1. Extract the data URL parser to a module-level helper shared by `format()` and
  `mapInput` - `packages/acp-runtime/src/protocol/acpMessageFormatter.ts`
- [x] 2. Normalize image and audio `file.content` in `mapInput` - same file
- [x] 3. Add a regression test for data URL and raw base64 image input -
  `apps/desktop/test/main/presenter/llmProviderPresenter/acpMessageFormatter.test.ts`
- [x] 4. Validate: targeted vitest, `bun run format`, `bun run check`.
  Formatter suite 6/6 (image + audio); format clean; lint guards and 17-package
  typecheck clean.
