# Mobile terminal (xterm.js)

## User need

The mobile Terminal screen should work like a real terminal, as an app like Termius does.

The old screen showed output as plain text, with colours and cursor moves dropped, and took
input one command at a time in a text field. Full-screen programs such as vim, htop, less and
tmux were unusable. The shell also ended when you left the screen.

## Acceptance criteria (Android)

- **A real terminal emulator.** The page runs xterm.js 6 (the same version desktop uses), so
  colours, the cursor, alternate screens and mouse modes behave as on desktop. The page is
  bundled into the app and works offline.
- **Typing.**
  - Each key goes to the shell as typed. The keyboard is in plain-key mode (no suggestions or
    autocorrect), the visible-password trick Termux uses.
  - Keys travel over HTTP one request at a time, so they arrive in order.
- **Extra-key row**, scrollable:
  - Esc, Tab, Ctrl, Alt, the four arrows, `| / - ~`, Home, End, PgUp, PgDn, Paste and a
    keyboard toggle.
  - Ctrl and Alt are sticky: one tap arms them for the next key, a second tap locks them.
  - Arrows, Home and End follow the program's cursor-key mode, so they work in vim and less.
- **Touch.**
  - Drag to scroll, with fling. In full-screen programs a drag scrolls with the mouse wheel
    when the program uses the mouse, and with arrow keys otherwise.
  - Tap to show the keyboard. Taps reach programs that use the mouse.
  - Tap a URL to open it.
  - Long-press to select, then Copy.
  - Pinch to zoom; the text size is remembered.
- **Size.** The shell's size follows the screen: the keyboard, rotation and zoom all resize it.
- **Shells outlive the screen.**
  - Leaving the screen keeps the shells running. Coming back reattaches to the newest running
    shell for that project.
  - Tabs switch between shells, `+ New` starts another, and ✕ closes the current one.
  - Shells that have ended are closed when you leave.
- **Recovery.** After a missed output event or a reconnect, the screen reloads from the
  daemon's scrollback (about 1 MB), so text is not lost or doubled.
- **Daemon environment.** Shells get `TERM=xterm-256color`, `COLORTERM=truecolor`, and a
  UTF-8 locale when none is set.

## Out of scope

- **iOS** keeps the plain-text screen, because the app's WebView module is Android-only.
- **A native renderer** (drawing the cells in Kotlin): xterm.js already handles emulation and
  drawing.
- **Hardware-keyboard shortcut customisation, themes and font choice.**
