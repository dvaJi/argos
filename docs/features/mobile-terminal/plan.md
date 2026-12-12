# Plan: mobile terminal

1. **WebView module** (`Modules/WebView`):
   - an opt-in `messaging` bridge (`window.ArgosBridge.postMessage`, which calls `onMessage`),
     never turned on for artifacts;
   - `postMessage()`, which calls `window.argosReceive` in the page;
   - `rawKeyboard`, which overrides `onCreateInputConnection` to make a visible-password input
     with no suggestions.
2. **Device module:** `readText()` for Paste.
3. **Shared pure modules** in `src/terminal/`, used by both the page and the screen:
   - `protocol.ts` (the messages, and parsing them);
   - `keys.ts` (key encoding and sticky modifiers);
   - `links.ts`;
   - `inputQueue.ts` (one request in flight).
4. **The page** (`terminal-page/main.ts`): xterm with the fit addon, the key row, touch
   gestures and the bridge. `scripts/build-terminal-page.ts` bundles the page, xterm and its
   CSS into `src/terminal/page.gen.ts`, and a test fails when that file is stale.
5. **The screen** (`screens/Terminal.tsx`):
   - shell tabs;
   - attach and replay with seq de-duplication, and reattach on a gap or reconnect;
   - output batched about once a frame;
   - resize debounced;
   - the text size saved in MMKV;
   - iOS falls back to `PlainTerminal.tsx`.
6. **Daemon:** `COLORTERM` and `LANG` defaults for shells.
