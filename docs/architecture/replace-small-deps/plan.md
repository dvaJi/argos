# Replace small dependencies with built-ins — plan

- Add `packages/shared/src/id.ts` and `packages/shared/src/frontmatter.ts`; add `yaml` to `@argos/shared`.
- Swap imports across daemon, desktop and runtime packages; update the tests that mocked the old modules.
- Add `packages/mcp-runtime/src/inMemory/httpJson.ts` and move the search/knowledge servers to it.
- Use `fetch` with a runtime-specific proxy option in `serverManager.testNpmRegistrySpeed`.
- Add `packages/file-adapters/src/xmlText.ts` and use it in the PPTX and OpenDocument adapters.
- Remove the dependencies from the manifests and the root catalog.

Tests: `bun run format`, `bun run check`, `bun run knip`, and the desktop tests touching skills, files and workers.
