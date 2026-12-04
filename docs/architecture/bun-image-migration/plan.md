# Plan: bun-image-migration

## Approach

Route name `image.process` and its base64-in/base64-out shape are kept; only the
operation set shrinks to what `Bun.Image` serves. The handler is extracted into
a small module so it is unit-testable with `bun:test`. Features that depended on
compositing (watermark, stitching) are deleted end to end — no shims.

## Affected interfaces

| Surface | Change |
|---|---|
| `packages/shared-contracts/src/routes/image.routes.ts` | `resize.fit` enum → `inside \| fill` (width required); remove `gif` op, `composite` op; `toFormat.format` → `jpeg \| png \| webp` |
| `packages/shared-contracts/src/routes/tab.routes.ts` | `tab.stitchImagesWithWatermark` route + watermark schemas deleted; route removed from the catalog in `routes.ts` |
| `packages/shared/src/types/presenters/legacy.presenters.d.ts` | `stitchImagesWithWatermark` removed from the presenter interface |
| `apps/daemon/src/dispatch/imageProcess.ts` (new) | `processImageOperations(input)` on `Bun.Image`; metadata always read from the original input bytes |
| `apps/daemon/src/dispatch/daemonDispatcher.ts` | Delegate `image.process` to the new module; drop the sharp import |
| `apps/desktop/src/main/presenter/tabPresenter.ts` | `stitchImagesWithWatermark` method deleted |
| `apps/desktop/src/main/routes/index.ts` | stitch route case deleted |
| `apps/desktop/src/main/lib/watermark.ts`, `scrollCapture.ts` | Deleted (no other importers) |
| `apps/desktop/src/main/contextMenuHelper.ts` | GIF saves write the original buffer; jpg/png/webp keep using `image.process` |
| `packages/ui/api/TabClient.ts` | `stitchImagesWithWatermark` method deleted |
| `packages/ui/src/composables/usePageCapture.ts` | Capture rewritten as single-segment (visible viewport); scroll-stitch loop, `maxIterations`, and the stitch call removed |
| `packages/ui/src/composables/message/types.ts` + `MessageList/MessageListRow/MessageItemAssistant` | watermark-only `modelInfo` plumbing removed |
| `apps/daemon/package.json` | Remove `sharp` |
| `apps/desktop/vite.config.ts` | Remove `sharp` from `external` |
| `apps/desktop/electron-builder.yml` | Remove `sharp`/`@img` asarUnpack section |
| `Dockerfile.build.linux` | Remove `bun install --cpu=wasm32 sharp`; bump base `oven/bun:1.3.14` → `1.4.4` (Bun.Image required at runtime) |
| `apps/desktop/resources/skills/pptx/scripts/html2pptx.js` | Remove dead `require('sharp')` |
| `.agents/skills/bun-file-io/SKILL.md` | Update the `Bun.Image` audit note (adopted in the daemon route; composite/gif-encode/SVG still missing) |

## Data flow (unchanged)

Callers base64-encode → `image.process` → ops applied in order → base64 out.
`ImageFileAdapter` (metadata / 256px thumbnail / 1200px LLM content) keeps
working unchanged; `metadata` returns input dimensions.

Capture flow: `usePageCapture` scrolls the target's top into view, captures one
visible-viewport segment via `tab.captureCurrentArea`, and returns it directly —
no desktop round-trip for post-processing.

## Decisions

- **No compatibility shims**: single-user app — removed contracts are deleted,
  not tolerated as optional fields. Old inputs fail zod validation loudly.
- **Route deleted, not renamed**: `tab.stitchImagesWithWatermark` had no
  remaining purpose (single segment, no watermark), so it is gone entirely.
- **Resize requires width**: Bun.Image's `resize(width, height?)` has no
  height-only form, so the contract requires `width` (no caller sent a
  height-only resize).
- **Metadata semantics**: fresh `Bun.Image` instance on the raw input bytes per
  `metadata` op; metadata describes the input, not transformed pixels.
- **Docker base bump**: daemon needs `Bun.Image` where it runs; the image was
  already stale relative to the pinned 1.4.4 toolchain.

## Test strategy

- New `apps/daemon` bun:test: generates a PNG in-test, runs
  `processImageOperations` for metadata / resize+jpeg / png / webp / toFormat,
  asserts output decodes with the expected dimensions/format; asserts removed
  ops fail zod validation.
- Desktop dispatcher test updated (stitch assertions removed).
- `bun test` (daemon), `bun run lint` (architecture + bun-file-io guards),
  `bun run typecheck`, `bun run format`.
