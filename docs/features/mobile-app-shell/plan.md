# Plan

- **Navigation**: `Home` is the root of the stack and holds NitroUI's bottom tab navigator.
  `useHomeNavigation` gives a tab screen both navigators, so it can switch tabs or push a screen.
- **Chat list**: `lib/chatRows.ts` stays pure. It filters rows and groups them by local calendar day;
  `Chats.tsx` turns the groups into list items.
- **Shared parts**: `ui/ListParts.tsx` (tile, section title, placeholders, empty state) and
  `ui/TabHeader.tsx` serve the tabs. `SettingsPage` uses the tab header when it has no `onBack`.
- **Loading**: `ServerProvider` exposes `projectsLoaded`, set after the first successful load.
- **Touch**: `Pressable` dims through a gesture that recognizes together with every other one, so
  taps, long presses and scrolling keep working. Haptics are a `Device` module method.
- **Icon and splash**: Android resources made from the desktop icon. Min SDK 26 means adaptive icons
  are enough.

## Risks

- `Device` gained a native method: rebuild the app; a JS-only reload on an older build fails.
- The tab badge counts loaded chats only, not every page on the server. For the same reason an empty
  filter offers *Load older chats* and only says "All clear" once every page is loaded.
- The badge and *Needs you* read the session status `blocked`, which the daemon had defined but never
  wrote. `TurnCoordinator.setWaitingForUser` now writes it while a prompt (permission, question, form)
  is open, for Pi and ACP turns, and goes back to `generating` once the last one is answered. Code that
  asks "is a turn open?" uses `isRunningSessionStatus` (UI: `isSessionBusy`), so queueing, moving,
  deleting and stopping treat a waiting chat like a working one.
