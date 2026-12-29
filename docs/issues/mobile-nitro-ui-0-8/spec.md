# Mobile: NitroUI SDK 0.6.1 to 0.8.0

## User need

Keep the mobile app on the newest NitroUI SDK. For Argos, 0.7 and 0.8 bring Android fixes
for blank screens after a navigator unmounts in the background or a stack is replaced while
a modal is open, an iOS list crash fix, a smaller Android APK and a newer Hermes compiler.

## Acceptance criteria

- Every NitroUI SDK package (`nitro-ui-*`, `nitro-links`, `nitro-mmkv`, `nitro-networking`)
  and the local modules' `nitro-ui-renderer` dependency are on 0.8.0.
- `react` (19.3.0), `nitro-core` and `nitro-keychain` (0.1.0) stay put: the 0.8.0 packages
  pin the same React and `nitro-core`, and `nitro-keychain` has no newer release.
- The local patches are carried forward:
  - **Navigation** (slide and fade push/pop transitions): rebased. Upstream now skips the
    exit animation when a card has to move into a sheet, so our transitions do too.
  - **Renderer** (muted hint colour): carried unchanged.
- Long presses keep working. On Android the gesture now continues after the finger leaves
  the view. `Pressable` acts when the press begins, so it needs no change.
- `nitro-ui upgrade --json` reports no pending native migrations.
- The typecheck, the tests and an Android build pass.

## Out of scope

- New APIs such as widgets, `useViewSize` and Material Symbols.
