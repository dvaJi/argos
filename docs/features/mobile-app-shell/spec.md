# Mobile app shell

## User need

The phone app worked but looked like a prototype: a default launcher icon, a blank start, every
section behind small header icons, a flat list of chats, and no response to touch.

## Goal

Make the app look and feel like a finished Android app, without changing what it can do on the server.

## Acceptance criteria

1. The launcher shows the Argos mark (adaptive and themed icon); starting the app shows it on a
   splash screen in the app's background color.
2. Chats, Projects and Settings are bottom tabs. The Chats tab shows how many loaded chats need the
   user. Every other screen covers the tabs.
3. The chat list groups chats under Pinned, Today, Yesterday, Previous 7 days and Older, and filters
   by All, Needs you and Working. Rows lead with a tile: the project's initial in a color that is
   always the same for that project, or an icon without a project.
4. Chats and projects show placeholder rows until the first load ends; "No projects" and "No chats"
   never show before that.
5. A new chat offers starter prompts that fill the composer and do not send. They hide while the
   keyboard is up.
6. In a chat, scrolling up shows a *Latest* button that returns to the newest message, a waiting
   reply pulses, and a message's menu has *Copy text*.
7. Anything tappable dims while pressed; switches, sending and long presses give haptic feedback.

## Constraints

- Mobile only: no daemon or shared-contract changes.
- Visual values come from `src/ui/theme.ts`.

## Non-goals

- Renaming the app id (`com.example.mobile`): it would drop the phone's pairing.
- Release signing, iOS icons, a light theme, closing sheets with the back gesture.

## Open questions

None.
