/**
 * Storybook is a plain browser, not Electron: select the browser LocalApi
 * (clipboard, window ids…) before any app module reads it. Stores such as
 * `stores/ui/session` ask for the window id while their module loads, which
 * throws when the runtime claims to be Electron without a preload.
 *
 * Must be the first import of `.storybook/preview.tsx`.
 */
window.__argosRuntimeKind = "browser";
