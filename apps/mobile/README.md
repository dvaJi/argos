# Argos mobile (prototype)

A NitroUI (https://nitro-ui.com) app that pairs with a remote Argos Server and
chats with its agents. NitroUI renders native views from React
with its own CLI and runtime (Hermes + Nitro). It is not Expo or React Native.

This folder lives with the other apps but is **excluded from the bun workspace**
(`"!apps/mobile"` in the root `package.json`): NitroUI pins React `19.3.0`
exactly, and the monorepo catalog uses `^19.3.x`. It has its own `bun.lock`, so
run `bun install` inside it. Code style is the repo's: root `bun run format` and
`bun run lint` (oxfmt + oxlint with the React Compiler rules) cover `src/` and
`Modules/`. `bunfig.toml` pins bun's hoisted linker, which the NitroUI CLI needs.

## What it does

The app has three bottom tabs: **Chats** (badged with the chats that need you), **Projects** and
**Settings**. Everything else opens on top of them. See `docs/features/mobile-app-shell`.

1. **Onboarding**: welcome → enter the server address and the short code printed
   by `argos-daemon pair` (or paste a full `ARGOS1 …` code) → paired.
2. **Chats**: every conversation on the server (including ones started on the
   desktop), grouped by day with pinned ones first, with agent, project, age and a
   working/error badge. Filter by *Needs you* or *Working*. Live-updates via
   `sessions.updated`; older pages load on demand. Open one to read and continue it.
3. **New chat**: pick an agent (Argos agents and ACP agents such as Codex or OpenCode), a
   project, and where it works: the current checkout, a new git worktree from any branch, or
   a worktree Argos made earlier. Model, reasoning effort and mode are chips in the composer.
   It starts from the defaults set on the desktop: the project's model and workspace, and the
   agent's model and disabled tools. If sending fails, the text goes back to the composer.
   Starter prompts on the empty screen fill the composer without sending.
4. **Chat**: streamed replies rendered as markdown (headings, lists, task items,
   code blocks, quotes, tables, links, inline bold/italic/code/strikethrough), and stop.
   Runs of tool calls collapse into one row ("Read 2 files", or a lone command itself)
   that opens into the individual calls. The header shows the chat's project and agent,
   with a shortcut to the project. While a reply runs, sending a message redirects it
   (`chat.steerActiveTurn`); with a permission pending, the prompt is declined first.
   *Load earlier messages* at the top pages back through long chats, and *Latest* returns
   to the newest message after scrolling up.
5. **Permission prompts**: tool permission requests show as cards with Allow once / Decline;
   agent questions are answerable with their options or, when the agent accepts free
   text, by typing in the composer. ACP input requests (forms or a link to open) dock
   above the composer. Prompts survive a relaunch; a prompt whose run has ended shows
   as "No longer waiting".
6. **Projects**: the *Projects* tab lists the server's projects (pinned
   first, archived behind a toggle) with their chat counts. A project shows its chats and
   starts new chats in it; *Edit* renames, pins or archives it. *Add project* clones a
   repository (browse or search GitHub when `gh` is signed in on the server), creates a
   folder (optionally `git init`), or registers a folder that already exists on the server.
   New chats can pick a project too.
7. **Model and effort**: the chip in the composer shows the chat's model; tap it to switch.
   Argos agents list the models enabled on the server (search, or filter by provider); an
   open chat switches from its next message, a new chat starts on the pick. ACP agents
   list their own model option once their session is running — for a new chat that is as
   soon as an agent and a project folder are picked, because the phone starts the draft
   session the first message later runs in (`sessions.ensureAcpDraft`, like the desktop).
   Models that reason also get an effort chip; every other option an ACP agent reports gets
   its own chip.
8. **Connection**: the Chats header shows the connection state; tap it for the
   Connection screen (server health, live-update state, last errors, *Disconnect this
   phone*, which revokes the device session on the server). A banner with Retry appears
   when the connection has been down for a few seconds; pull the chat list to refresh.
9. **Chat management**: long-press a chat (or *⋯* in a chat) to rename, pin, archive or
   delete it. *Search* on the Chats header searches every chat's messages.
10. **Message actions**: long-press your message (or *⋯* under an answer) to copy it,
    edit and resend, retry, or fork the chat from there. *Undo last turn* (chat menu) reverts the
    files the last turn changed and puts the message back in the composer.
11. **Mode and plans**: the mode chip switches Argos agents between Plan, Manual, Auto
    and Bypass; new chats start in Auto (ACP agents show their own modes). A plan waiting for approval docks
    above the composer with Approve / Approve, ask first / Revise.
12. **Queue**: while a turn runs, sending queues the message for after it (like the
    desktop); queued messages can be sent now (steer) or removed.
13. **Project tools**: a project has *Changes* (git status and per-file diffs), *Files*
    (browse, search, read; markdown preview) and *Terminal* (a shell in the project).
14. **Automations**: *Settings → Automations* lists scheduled tasks and triggers; toggle them
    or run a task now.
15. **Photos**: chats with ACP agents (Claude Code, Codex…) can attach up to 4 photos,
    scaled to 1600 px JPEG on the phone.
16. **Notifications**: Connection → *Set up notifications* turns on push alerts through
    the ntfy app (needs you, finished, failed, scheduled tasks). Tapping one opens the
    chat. See `docs/features/mobile-push-ntfy`.
17. **Workspace (Artifacts)**: replies with `<antArtifact>` blocks show a card instead of
    raw markup; tap it for the full-screen Workspace at that artifact. The Artifacts
    section lists the chat's artifacts (newest first), with Preview/Source, Copy and
    *All artifacts*. Code and Markdown render natively; HTML, SVG, Mermaid and React render
    in a native WebView (Android). Changes, Files, Browser and Terminal are designed as
    later sections of the same screen. See `docs/features/mobile-workspace-viewer`.
18. **Settings**: the *Settings* tab sets up the paired server.
    - *Usage*: how much is left of the Claude Code and Codex plans and when they reset, plus
      cost (at API prices) and tokens by day, agent and model.
    - *Providers*: grouped by what is on, ready and not set up; on/off, API key, base URL, connection test, model switches, and your own providers.
    - *Argos agents*: create, edit (instructions, default model, MCP servers), switch, delete.
    - *ACP agents*: install, update, repair, switch and uninstall, or add one by command.
    - *MCP servers*: switch, add, restart and remove servers, and see their tools.
    - *Skills*: read, install from a link, remove.
    - *Server*: update Argos, install runtimes (Node.js, uv, …), switch plugins.

    Saved keys, environment variables and headers are never shown. Sign-ins that need a browser
    (Copilot, Vertex, Bedrock, MCP OAuth) stay on the desktop. See `docs/features/mobile-settings`.

## How it talks to Argos

| What | How |
|------|-----|
| Pair | `POST /api/v1/pair { code, kind: "bearer", device }` → session token + server identity |
| Routes | `POST /api/v1/route { route, input }` with `Authorization: Bearer <token>` |
| Events | `POST /api/v1/events/ticket` → `ws://…/api/v1/events?ticket=…` (single-use, 30 s); NitroUI's WebSocket cannot send headers or subprotocols |
| Chats | `sessions.listLightweight` (drafts, subagents and archived threads hidden), refreshed on `sessions.updated` |
| Chat | `sessions.create { agentId, message: "", manualApproval?, projectDir? }` → `chat.sendMessage`; `sessions.restore` (newest 100) on open, reconnect and turn end; `chat.steerActiveTurn` to redirect a running reply |
| Older messages | `sessions.listMessagesPage { cursor }` from the cursor `sessions.restore` returned; restores merge into the loaded pages |
| Prompts | pending `action` blocks (`tool_call_permission`, `question_request`, `elicitation_request`) → `chat.respondToolInteraction` with the block's `tool_call.id` (or `extra.elicitationRequestId`); answers are `permission`, `question_option`, `question_custom` (when `extra.questionCustom` is true) or `elicitation` |
| Agents | `sessions.getAgents`; ACP agents use `providerId: "acp"` |
| Projects | `project.listRecent` + `project.listSettings` + `project.listEnvironments` joined by `normalizeProjectKey` (ported in `src/lib/projects.ts`); edits via `project.updateSettings`; adding via `project.sourceControlStatus`, `project.listGithubRepositories`, `project.cloneRepository`, `project.create`, `project.addExisting`; new chats pass `projectDir` to `sessions.create` |
| Model | new chats: the pick, else the project's `defaultModel` → agent's `defaultModelPreset` → server `preferredModel` → `defaultModel` → first enabled chat model. Picker: `providers.listSummaries` + `models.statusSnapshot` + `providers.listModels` (stored models count once enabled, custom ones until disabled, like the desktop); `sessions.setModel` switches an open chat. ACP: `sessions.ensureAcpDraft` (agent + project folder) so the model and mode options exist before the first message, then `sessions.getAcpSessionConfigOptions` / `setAcpSessionConfigOption` on any of its options; the first message runs in that draft, which `chat.sendMessage` activates |
| Chat management | `sessions.rename`, `sessions.togglePinned`, `sessions.setArchived`, `sessions.delete`; `sessions.searchHistory` (50 hits) |
| Message actions | `sessions.retryMessage`, `sessions.editUserMessage` + retry, `sessions.fork`, `sessions.undoState` / `undo` / `redo` |
| Mode and plans | `sessions.getAgentMode` / `setAgentMode`; ACP `mode` config option; `sessions.getPlan` / `approvePlan`, refreshed on `chat.plan.updated` |
| Queue | `sessions.queuePendingInput`, `listPendingInputs`, `steerPendingInput`, `deletePendingInput`; `sessions.pendingInputs.changed` |
| Project tools | `workspace.register` (never unregistered), `workspace.getGitStatus` / `getGitDiff`, `readDirectory`, `searchFiles`, `readFileText`; `terminal.create` / `attach` / `input` / `kill` with `terminal.output` / `terminal.exit` events subscribed only while the screen is open |
| Automations | `scheduledTasks.list` / `toggle` / `fireNow`, `triggers.list` / `toggle` |
| Providers | `providers.listSummaries` / `update` (changed fields only) / `add` / `remove` / `testConnection` / `refreshModels` / `listModels`, `models.statusSnapshot` / `setStatus` |
| Argos agents | `config.listAgents` / `createArgosAgent` / `updateArgosAgent` / `deleteArgosAgent`; before removing any agent, `sessions.getAgentTransferImpact` then `moveAgentSessions` or `deleteAgentSessions` |
| ACP agents | `config.getAcpState` / `setAcpEnabled`, `listAcpRegistryAgents`, `ensureAcpAgentInstalled`, `updateAcpAgent`, `repairAcpAgent`, `uninstallAcpRegistryAgent`, `setAcpAgentEnabled`; `listManualAcpAgents` / `addManualAcpAgent` / `updateManualAcpAgent` / `removeManualAcpAgent` |
| MCP servers | `mcp.getEnabled` / `setEnabled`, `getServers`, `getClients`, `addServer`, `removeServer`, `setServerEnabled`. The switches only save, so the app follows them with `startServer` / `stopServer` |
| Skills | `skills.listMetadata` / `readSkillFile` / `installFromUrl` / `uninstall` |
| Server | `daemon.getUpdateStatus` / `applyUpdate`, `toolchains.list` / `install`, `plugins.list` / `enable` / `disable` |
| Usage | `usage.getLimits`, `usage.getStats { window }`; the server also reads the logs of Codex, Claude Code, OpenCode and Gemini on its machine |
| Slow routes | installs, tests and server starts go over the event socket (`{ type: "route" }` → `route:response`), because an HTTP request that stays silent can be dropped |
| Photos | `chat.sendMessage` with `content: { text, files: [{ name, path: "", mimeType, content: "data:image/jpeg;base64,…" }] }` (ACP agents only) |
| Notifications | `push.getSettings` / `setSettings` / `sendTest`; the daemon posts to ntfy with `click: argos://chat/<id>` |
| Workspace | `sessions.restore` (newest 100) → artifacts parsed from `<antArtifact>` tags; live from `chat.stream.updated`, refreshed on `chat.stream.completed` / `failed` |
| Liveness | event-socket heartbeat (`device.getAppVersion` every 20 s, replaced after 45 s of silence); `GET /health` for the Connection screen |

One event socket per paired server lives in `ServerProvider`; screens only subscribe.

The session token is stored with `nitro-keychain` (Android Keystore / iOS
Keychain); the rest (`origin`, `serverName`) is in `nitro-mmkv`.

## Design tokens (`src/ui/theme.ts`)

Every visual value comes from `theme.ts`, styled after the Argos desktop dark theme:

- `colors`: semantic colors (`background`, `surface`, `text`, `textMuted`, `accent`, `danger`, …).
- `typography`: text styles spread onto `Text`, as in `<Text {...typography.callout} color={colors.textMuted}>`.
  The scale runs `display`, `largeTitle`, `title`, `headline`, `body`, `callout`, `subhead`, `footnote`,
  `caption`, plus `code` and `prose` (markdown replies) and `proseHeadings`.
- `space`, `radius` (`lg` for cards and bubbles, `pill` for anything fully rounded) and `size`
  (touch target, buttons, fields, composer, icon sizes).

`src/ui/theme.test.ts` fails on a hex color, font size, line height, corner radius or icon size written
as a literal outside `theme.ts`, and names the file and line. Add a token instead.

## Rich text (`Modules/RichText`)

NitroUI's `Text` holds a single plain string, so inline markdown needs its own view.
`Modules/RichText` is an app-local Nitro view (Kotlin, `TextView` + `Spannable`) that
renders styled runs and reports link taps. `src/lib/markdown.ts` parses replies into
blocks and runs (streaming-tolerant; unit tests in `src/lib/*.test.ts`, run with
`bun test src`), and `src/ui/Markdown.tsx` lays the blocks out with NitroUI views.

The native view is **Android only**. On iOS the same block layout renders with plain
`Text` runs (no inline bold/code/links) until a Swift implementation exists.

## Run it (Android, from Windows/Linux/macOS)

Requirements are listed in NitroUI's installation guide: Bun, JDK 17, Android SDK 36,
NDK `29.0.14206865`, and CMake `3.22.1` (`4.1.2` on Windows, with long paths enabled).

```sh
cd apps/mobile
bun install
bun run start                                 # JS dev server (port 8081)
bun run android --device <adb-serial>         # debug build (needs the dev server)
bun run android --device <adb-serial> --release  # standalone APK, no dev server
adb reverse tcp:8081 tcp:8081                 # emulator/USB device → dev server
```

Start a reachable server on the other machine: `argos-daemon --host 0.0.0.0`, then
`argos-daemon pair`. From the Android emulator, the host machine is `10.0.2.2`.

iOS needs a Mac with Xcode 27 (`bun run ios --device <UDID>`); it has not been
built yet.

## Device module (`Modules/Device`)

An app-local Nitro module (Kotlin, Android only) for what NitroUI doesn't cover: open a
URL in another app, copy text, the system photo picker (scaled and EXIF-rotated on the
phone), haptic feedback, and `argos://` links (`DeviceLinks` catches the launch intent and `onNewIntent`).

## WebView module (`Modules/WebView`)

An app-local Nitro view (Kotlin, Android only) wrapping `android.webkit.WebView` for
artifact previews. It loads inline HTML or a URL, with file/content access off, mixed
content blocked, no popups, and http(s) links either opened in the system browser
(`external`) or kept in the view (`internal`, for a future Browser section). JavaScript is
opt-in per preview and off for SVG.

## Known prototype limits

- **Input hint color is patched.** NitroUI's Android `TextInput` hard-codes a gray hint
  and exposes no prop for it, so `patches/nitro-ui-renderer@0.8.0.patch` (a `bun patch`)
  mutes it for this dark-only app. It's native: rebuild the app after `bun install`. Drop
  the patch once NitroUI exposes a hint color.
- **Sideways scrolling is patched.** NitroUI's layout engine caps a row `ScrollView`'s
  content at the viewport width, so it never scrolls. `patches/nitro-ui-layout-starlight@0.8.0.patch`
  carries the upstream fix (margelo/nitro-ui#1215). It's native: rebuild the app after
  `bun install`. Drop the patch once a NitroUI release includes it.
- **Inline markdown styling is Android-only** (see Rich text above). Code blocks wrap
  instead of scrolling horizontally.
- **Artifact previews are Android-only.** iOS shows Source for HTML, SVG, Mermaid and React
  until a WKWebView implementation exists. Mermaid and React previews load pinned runtimes
  from a CDN, so they need internet; Source works offline. HTML and SVG previews work
  offline.
- The Artifacts catalog covers the newest 100 messages of a chat (the same restore window
  as the chat); older artifacts are not listed.
- Artifact HTML is untrusted: it runs in a WebView with no file access and no navigation,
  links open in the system browser, and non-http(s) schemes are blocked. SVG previews
  disable JavaScript and scrub script content.
- **Typed pairing only.** There's no camera/QR or deep-link API in NitroUI yet; QR
  pairing needs a native module (`bun run nitro-ui module …`).
- ACP prompts (permissions and input requests) are only published live, not stored, so
  the phone shows them only while the chat is open; reopening the chat or reconnecting
  while one is waiting hides it. Answer those on the desktop.
- Photos reach ACP agents only: Argos agents get the message text alone, so the attach
  button only shows in ACP chats. The phone shows a "[1 photo]" note, not the image.
- The terminal shows plain text (escape sequences stripped, no full-screen apps) and its
  shell is killed when you leave the screen.
- Sheets (`ActionSheet`) don't close with Android's back gesture; tap outside or Cancel.
- Push notifications don't know what the phone shows: a chat open on the phone still
  sends "Finished" (only one open on the desktop counts as seen), and "Needs you" always
  fires. Photos are stored inline in the message, so they're downloaded again with the chat.
- New chats in a project ignore the project's default
  model and workspace mode (worktree) settings. An ACP agent's model and modes need a
  running session: the phone starts a draft one once an agent and a project folder are
  picked, so without a project they only show up after the first message. Leaving a new
  ACP chat unsent leaves its draft on the server, where the next new chat reuses it.
- **ScrollView needs ScrollViewContent.** On Android a `ScrollView` accepts only a
  `ScrollViewContent` child; anything else throws while rendering and blanks the whole
  navigator. `src/ui/nativeRules.test.ts` checks it.
- The activity handles rotation and dark mode itself (`configChanges` in the manifest, dark
  mode set in `MainActivity`), so they don't rebuild the screen.
- A project's chats are filtered on the phone (`sessions.list` only matches the exact
  folder, not subfolders), so older ones appear as more pages load.
- Route calls are plain HTTP, and the daemon drops requests after Bun's default 10 s idle
  timeout. A clone usually takes longer, so the phone then watches the project list until
  the new folder appears (up to 10 minutes) instead of waiting on the response.
- Plain `http://` is fine on a LAN/tailnet. Use HTTPS (reverse proxy) anywhere else.
