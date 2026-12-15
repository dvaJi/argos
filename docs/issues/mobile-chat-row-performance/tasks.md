# Tasks: Chat row performance

- [x] 1. Move relative time formatting into `lib/time.ts` with a cached formatter/date cache.
- [x] 2. Add pure `lib/chatRows.ts` row preparation, batch project label lookup and content comparator.
- [x] 3. Update Chats and Project lists to store prepared rows and compare row content.
- [x] 4. Update remaining `relativeTime` imports.
- [x] 5. Add unit tests for row preparation, equality, project labels and relative time.
- [x] 6. Run mobile tests, mobile typecheck, repository format and check.
- [ ] 7. Device check on a 120 Hz Android debug build (confirm no List warning overlay).
