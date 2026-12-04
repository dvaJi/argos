# Tasks: bun-image-migration

- [x] T1: Write SDD artifacts (spec.md, plan.md, tasks.md)
- [x] T2: Shrink `image.routes.ts` contract (fit enum, remove gif/composite/raw, width required)
- [x] T3: New `apps/daemon/src/dispatch/imageProcess.ts` on `Bun.Image`; wire into `daemonDispatcher.ts`
- [x] T4: Add daemon bun:test for `processImageOperations` — 6 tests pass
- [x] T5: Delete watermark/stitch feature end to end: `tab.stitchImagesWithWatermark` route + catalog entry, presenter method, `legacy.presenters.d.ts` entry, TabClient method, dispatcher test assertions; delete `watermark.ts` + `scrollCapture.ts`
- [x] T6: Rewrite `usePageCapture` as single-segment capture (scroll-stitch loop, `maxIterations`, stitch call removed)
- [x] T7: Remove watermark-only `modelInfo` plumbing (`CaptureOptions`, `MessageList`, `MessageListRow`, `MessageItemAssistant`); contextMenuHelper GIF saves write original bytes
- [x] T8: Remove sharp from `apps/daemon/package.json`, vite externals, electron-builder asarUnpack, Dockerfile (incl. base bump to oven/bun:1.4.4), pptx dead import; lockfile refreshed
- [x] T9: Update `.agents/skills/bun-file-io/SKILL.md` Bun.Image note
- [x] T10: Strip compat/migration-narrative comments (imageProcess.ts, image.routes.ts, contextMenuHelper.ts, tests) — present-tense only
- [x] T11: Verify — daemon `bun test` pass; desktop `test:main` pass; `@argos/ui` vitest pass; `bun run typecheck` 17/17; `bun run lint` pass; `bun run format` applied
