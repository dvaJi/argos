# Mobile new chat: composer parity with desktop

## User need

Starting a chat from the phone should offer the choices desktop and web offer. The old screen was
a wall of agent and project pills with an "Ask before changes" switch. The model was a faint
"Default model" label, and there was no reasoning effort, no mode picker and no worktree.

## Acceptance criteria

- **One composer** for new and open chats: the message on top, and below it attach, the control
  chips (scrollable) and send. The input grows with the text.
- **Argos agents** get chips for:
  - model, showing the model the chat will really use, not "Default model";
  - reasoning effort, with the model's own options and default; hidden when it has none;
  - mode: Plan, Manual, Auto, Bypass.
- **ACP agents** get a chip for every option they report (model, reasoning, mode, …), in the
  desktop's order. Booleans toggle.
- **New chat context:** agent, project, and workspace (current checkout, new worktree from a
  branch with an optional name, or an existing Argos worktree).
- **Defaults match desktop:**
  - model: project default → agent preset → preferred → default → first enabled;
  - a project whose default workspace is "worktree" starts in a new worktree;
  - the agent's disabled tools and subagent setting are sent with the new chat. The phone never
    sent them, so tools turned off for an agent were on in chats started there.
- **A worktree belongs to its repository** in the project list, chat counts and labels, as on
  desktop, so a chat in a worktree doesn't add a project.
- **An ACP agent needs a project** before sending, as on desktop.
- **Nothing is lost on a failure:** the text and photos go back to the composer, and a worktree
  already created is kept selected, so a retry uses it instead of making another.

## Deliberate differences

- **Mode starts at Auto.** Desktop starts at the agent's permission mode, which is Bypass by
  default. The phone already started at Auto, and widening that silently isn't this change's call.
- **No speed (service tier) control.** Desktop stores it, but no daemon code reads it.
- **Deleting worktrees** stays on desktop.

## Out of scope

- Skills, `/` commands and `@` mentions in the composer.
- Photos and files for Argos agents.
- Model favorites (desktop keeps them in the browser's storage).
