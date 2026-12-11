# Tasks

- [x] 1. Port the artifact parser and preview builders, with tests -
  `apps/mobile/src/lib/artifacts.ts`, `artifacts.test.ts`
- [x] 2. Add artifact message parts, structured metadata, artifact-thinking and stable keys -
  `apps/mobile/src/lib/chatModel.ts`, `chatModel.test.ts`
- [x] 3. Extract `CodeList` / `MarkdownBlocks` / `splitBlocks` and move `FileView` onto them -
  `apps/mobile/src/ui/*`, `src/lib/markdown.ts`, `src/screens/FileView.tsx`
- [x] 4. Build the Workspace shell, section registry and Artifacts section with its catalog -
  `apps/mobile/src/screens/Workspace.tsx`, `src/workspace/**`
- [x] 5. Render artifact cards in chat and navigate to the Workspace at the tapped artifact -
  `src/ui/ArtifactCard.tsx`, `src/ui/MessageRow.tsx`, `src/screens/Chat.tsx`, `src/screens/routes.ts`,
  `src/App.tsx`, `src/ui/Icon.tsx`
- [x] 6. Add the app-local Android WebView view (`html`, `url`, JS, link handling) -
  `apps/mobile/Modules/WebView/**`
- [x] 7. Validate: `nitro-ui prepare`, `bun run typecheck`, `bun test src`, root
  `bun run format` + `bun run check`
- [ ] 8. Device check (Android): streamed and restored cards, card → Workspace, back
  detail → list → chat (button and gesture), section pills, Copy, HTML/SVG/Mermaid/React
  previews, external links, oversize artifact, offline Mermaid/React error, rotation.
