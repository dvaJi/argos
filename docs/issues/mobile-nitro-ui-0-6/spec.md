# Mobile: NitroUI SDK 0.4 to 0.6.1

## User need

Update the mobile app's dependencies to the newest versions that work together, picking up
the NitroUI 0.5 and 0.6 fixes. These include Android scroll and text-layout freezes, iOS
image flashes, a newer Hermes, and release source maps.

## Acceptance criteria

- Every NitroUI SDK package (`nitro-ui-*`, `nitro-mmkv`, `nitro-networking`) and the
  local modules' `nitro-ui-renderer` dependency are on 0.6.1. `@types/react` is on 19.3.3.
- `react` stays at 19.3.0. `nitro-ui-renderer` 0.6.1 pins exactly that version, and its
  reconciler must match React exactly.
- `nitro-core` stays on the nightly that every 0.6.1 package depends on.
- The breaking changes are applied:
  - `Linking` is now imported from the new `nitro-links` package;
  - lists use `new ListDataSource<Types>(config)` instead of `createListDataSource`;
  - `nitro-ui-glass` is removed from `app.json` modules, since 0.5 no longer needs it.
- The local patches are carried forward:
  - **Navigation** (slide and fade push/pop transitions): carried unchanged.
  - **Renderer**: only the muted hint colour remains. 0.6 now takes the TextInput text
    colour from the theme, and the app forces night mode.
- `nitro-ui upgrade --json` reports no pending native migrations.
- The typecheck, the tests and an Android build pass.

## Out of scope

- `android:windowSoftInputMode="adjustResize"` is suggested for existing apps but is not
  a required migration. Screens already handle the keyboard with `useKeyboardInset`; leave
  it until there is a keyboard issue to fix.
