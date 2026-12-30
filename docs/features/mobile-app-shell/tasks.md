# Tasks

- [x] 1. Launcher icon and splash - `apps/mobile/android/app/src/main/res/**`, `AndroidManifest.xml`
- [x] 2. Bottom tabs with a badge - `src/screens/Home.tsx`, `useHomeNavigation.ts`, `routes.ts`, `src/App.tsx`
- [x] 3. Chat list sections, filters, tiles and placeholders, with tests - `src/lib/chatRows.ts`,
  `src/screens/Chats.tsx`, `src/ui/ListParts.tsx`
- [x] 4. Projects and Settings as tabs - `src/screens/Projects.tsx`, `src/ui/SettingsPage.tsx`, `src/lib/server.tsx`
- [x] 5. Starter prompts, *Latest*, *Copy text*, pulsing activity - `src/screens/Chat.tsx`,
  `src/ui/NewChatPanel.tsx`, `src/ui/MessageRow.tsx`, `src/ui/Pulse.tsx`
- [x] 6. Press feedback and haptics - `src/ui/Pressable.tsx`, `Modules/Device/**`
- [x] 7. Emulator check against a local server with a fake model: every item in the spec except haptics
- [x] 8. Review fixes, with tests: the daemon writes `blocked` while a prompt is open -
  `apps/daemon/src/host/turnCoordinator.ts`, `pi-provider-execution.ts`, `acp-provider-execution.ts`;
  the list refreshes on status changes and an empty filter offers older chats -
  `apps/mobile/src/lib/useConversations.ts`, `src/screens/Chats.tsx`
- [ ] 9. Phone check: haptics, themed icon, scrolling a long chat, a live approval on the badge
