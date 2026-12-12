# Plan: mobile new chat

Mobile only: every route already exists on the daemon.

1. **Pure modules** (`src/lib`), ported from the desktop logic named in each file:
   - `reasoning.ts`: effort options and default from `models.getCapabilities`,
     falling back to the model's `reasoning` flag (the daemon's lookup returns nothing today);
   - `worktrees.ts`: git info, default base branch, creating a worktree;
   - `newChat.ts`: default model, agent defaults, and the `sessions.create` input;
   - `models.ts`: ACP option kinds and order.
2. **Hooks:** `useNewChat` (choices and their defaults), `useEffort`, `useAcpOptions`.
3. **`useArgosChat`** creates the worktree, then the session, then sends. For an ACP agent in a
   new worktree it starts a draft session there and copies the options picked on the first one.
4. **UI:** `ui/Composer.tsx`, `ui/NewChatPanel.tsx`, `ui/NewChatSheets.tsx`, a scrollable
   `ActionSheet`, and provider filters on the Model screen.

**Slow worktrees:** `workspace.gitCreateWorktree` fetches, which can outlast the daemon's 10 s
idle timeout while git carries on. The phone names the branch itself, so after a dropped request
it can find that worktree, and it waits until the daemon has registered it (checkout finished).

**Tests:** unit tests for the pure modules and the create flow with a fake client; then an
emulator run against an isolated daemon.
