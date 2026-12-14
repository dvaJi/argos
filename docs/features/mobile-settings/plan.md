# Plan: mobile settings

Mobile, plus one daemon route: `skills.readSkillFile` was on the desktop-only list although it only
reads a file, so a skill could be listed and not read (the web UI's editor too). The daemon now answers
it like the other skill routes.

1. **`lib/settings/*`:** one file per area with the route calls and plain functions (payloads,
   status text) that can be tested without a phone. Raw server objects are reduced there, so secrets
   don't reach a screen.
2. **Slow routes over the event socket** (`lib/socketRequests.ts`). The daemon's HTTP server can
   drop a request that stays silent for 10 seconds (Bun's default), and the phone gives up after 20, so
   an install could fail on the phone while it carried on in the server. The event socket already accepts routes, which is how the desktop sends them, so
   this works with servers people already run. `route(name, input, slowMs)` uses it when connected.
3. **`useSettings`:** loads a screen's data, reloads it on focus and after every action, and runs one
   action at a time.
4. **`ui/SettingsPage.tsx`:** page, section, row and form shared by the screens.
5. **Screens** in `screens/settings/`. The Model screen also picks an agent's default model.

The daemon only saves the MCP switches; starting and stopping is the client's job. The phone does it
in the same order as the desktop (`packages/ui/src/stores/mcp.ts`) and leaves plugin servers alone.

**Tests:** unit tests for `lib/settings` and the socket requests; every route against a temporary
daemon; the screens on an Android emulator.
