# Spec: Replace sharp with Bun.Image in the daemon image route

## User need

Drop the `sharp` npm dependency (native libvips binaries, wasm32 install dance in
the Linux Docker build, asar-unpack packaging rules) and use Bun's built-in
`Bun.Image` for image processing. Features that `Bun.Image` cannot serve are
removed outright — no compatibility shims, no fallbacks (single-user app).

## Background (verified on the pinned runtime)

Probed `Bun.Image` on Bun 1.4.4 (2026-12):

- Works: `metadata()`, `resize()` (`fit: "inside" | "fill"`), `jpeg/png/webp` encode.
- Missing: `.composite()` (no compositing at all), `.gif()` encode (GIF is
  decode-only), SVG input decode, raw pixel access.

`sharp` was used in exactly one place: the daemon's `image.process` route
(`apps/daemon/src/dispatch/daemonDispatcher.ts`). The pptx skill script
(`html2pptx.js`) required sharp but never called it (dead import).

## Goal

1. Rewrite the `image.process` daemon handler on `Bun.Image`; remove `sharp`
   from the workspace.
2. Remove the operations `Bun.Image` cannot serve from the route contract
   (`composite`, `gif` encode, `toFormat: "gif" | "raw"`).
3. Delete the watermark + stitching feature end to end: the
   `tab.stitchImagesWithWatermark` route, presenter method, TabClient method,
   capture-loop scroll/stitch machinery, and the watermark-only `modelInfo`
   plumbing. Capture is single-segment (visible viewport).
4. Keep every still-supported call path working: image file adapter
   (metadata/thumbnail/LLM content), context-menu save (jpg/png/webp; GIF
   saves write original bytes unchanged).

## Acceptance criteria

- [x] `sharp` no longer appears in any `package.json`, the lockfile, the Vite
      externals, `electron-builder.yml`, or `Dockerfile.build.linux`.
- [x] `image.process` handles `metadata`, `resize`, `jpeg`, `png`, `webp`,
      `toFormat(jpeg|png|webp)` via `Bun.Image`; daemon has a bun:test for it.
- [x] `tab.stitchImagesWithWatermark` route, presenter method, and TabClient
      method deleted; no compat shim remains; code comments are present-tense
      (no migration narrative).
- [x] `watermark.ts` and `scrollCapture.ts` deleted; no dangling imports.
- [x] GIF "save image" writes original bytes.
- [x] `bun run format`, `bun run lint`, typecheck, daemon + desktop + UI tests
      pass.

## Constraints

- `metadata` semantics: metadata is read from the original input bytes, not
  from post-resize pixels.
- Desktop main-process code keeps `node:fs`/Electron APIs; only the daemon
  (Bun runtime) touches `Bun.Image` — the architecture guard forbids `Bun.*`
  in `apps/desktop/src` and `packages/*`.

## Non-goals

- No replacement compositing/watermark implementation.
- No migration of the pptx skill's documented asset-rasterization guidance
  (it instructs skill consumers, not repo code); only its dead import goes.

## Open questions

None — the accept-loss decision was made by the user; full removal (no
compat shims) was confirmed afterwards.
