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

1. **Onboarding**: welcome → enter the server address and the short code printed
   by `argos-daemon pair` (or paste a full `ARGOS1 …` code) → paired.
2. **Chats**: every conversation on the server (including ones started on the
   desktop), with agent, project, age and a working/error badge. Live-updates via
   `sessions.updated`; older pages load on demand. Open one to read and continue it.
3. **New chat**: pick any enabled agent (Argos agents and ACP agents such as Codex or
   OpenCode). For Argos agents, *Ask before changes* starts the session in manual
   approval mode.
4. **Chat**: streamed replies rendered as markdown (headings, lists, task items,
   code blocks, quotes, tables, links, inline bold/italic/code/strikethrough), tool
   activity, and stop.
5. **Permission prompts**: tool permission requests show as cards with Allow / Deny;
   agent questions with options are answerable too. Prompts survive a relaunch; a
   prompt whose run has ended shows as "No longer waiting".
6. **Disconnect**: tap the Chats header → *Disconnect this phone* revokes the
   device session on the server.

## How it talks to Argos

| What | How |
|------|-----|
| Pair | `POST /api/v1/pair { code, kind: "bearer", device }` → session token + server identity |
| Routes | `POST /api/v1/route { route, input }` with `Authorization: Bearer <token>` |
| Events | `POST /api/v1/events/ticket` → `ws://…/api/v1/events?ticket=…` (single-use, 30 s); NitroUI's WebSocket cannot send headers or subprotocols |
| Chats | `sessions.listLightweight` (drafts, subagents and archived threads hidden), refreshed on `sessions.updated` |
| Chat | `sessions.create { agentId, message: "", manualApproval? }` → `chat.sendMessage`; `sessions.restore` (newest 100) on open, reconnect and turn end |
| Prompts | pending `action` blocks (`tool_call_permission`, `question_request`) → `chat.respondToolInteraction` with the block's `tool_call.id` |
| Agents | `sessions.getAgents`; ACP agents use `providerId: "acp"` |
| Model | agent's `defaultModelPreset` → server `preferredModel` → `defaultModel` → first enabled chat model |

One event socket per paired server lives in `ServerProvider`; screens only subscribe.

The session token is stored with `nitro-keychain` (Android Keystore / iOS
Keychain); the rest (`origin`, `serverName`) is in `nitro-mmkv`.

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
NDK `29.0.14206865`, and CMake `3.22.1`.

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

## Known prototype limits

- **Inputs use light fields.** NitroUI 0.3's Android `TextInput` hard-codes black
  text and exposes no color prop.
- **Inline markdown styling is Android-only** (see Rich text above). Code blocks wrap
  instead of scrolling horizontally.
- **Typed pairing only.** There's no camera/QR or deep-link API in NitroUI yet; QR
  pairing needs a native module (`bun run nitro-ui module …`).
- Elicitation prompts and free-text answers to agent questions are answered on the
  desktop. Model switching, project selection, attachments and loading messages older
  than the newest 100 are not implemented.
- Plain `http://` is fine on a LAN/tailnet. Use HTTPS (reverse proxy) anywhere else.
