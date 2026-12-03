# Argos mobile (prototype)

A NitroUI (https://nitro-ui.com) app that pairs with a remote Argos Server and
chats with its built-in `argos` agent. NitroUI renders native views from React
with its own CLI and runtime (Hermes + Nitro). It is not Expo or React Native.

This folder lives with the other apps but is **excluded from the bun workspace**
(`"!apps/mobile"` in the root `package.json`): NitroUI pins React `19.3.0`
exactly, and the monorepo catalog uses `^19.3.x`. It has its own `bun.lock`, so
run `bun install` inside it. Code style is the repo's: root `bun run format` and
`bun run lint` (oxfmt + oxlint with the React Compiler rules) cover `src/`.

## What it does

1. **Onboarding**: welcome → enter the server address and the short code printed
   by `argos-daemon pair` (or paste a full `ARGOS1 …` code) → paired.
2. **Chat**: streams replies from the `argos` agent, shows tool activity
   ("Used bash"), resumes the last chat on launch, "New chat", stop while streaming.
3. **Disconnect**: tap the header → *Disconnect this phone* revokes the
   device session on the server.

## How it talks to Argos

| What | How |
|------|-----|
| Pair | `POST /api/v1/pair { code, kind: "bearer", device }` → session token + server identity |
| Routes | `POST /api/v1/route { route, input }` with `Authorization: Bearer <token>` |
| Events | `POST /api/v1/events/ticket` → `ws://…/api/v1/events?ticket=…` (single-use, 30 s); NitroUI's WebSocket cannot send headers or subprotocols |
| Chat | `sessions.create { agentId: "argos", message: "" }` → subscribe `chat.stream.*` → `chat.sendMessage`; `sessions.restore` after every (re)connect |
| Model | server `preferredModel` → `defaultModel` → first enabled chat model of the first enabled provider |

The session token is stored with `nitro-keychain` (Android Keystore / iOS
Keychain); the rest (`origin`, `serverName`, current chat id) is in `nitro-mmkv`.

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
- **No rich markdown.** `Text` has no inline styling, so replies are shown as cleaned-up
  plain text.
- **Typed pairing only.** There's no camera/QR or deep-link API in NitroUI yet; QR
  pairing needs a native module (`bun run nitro-ui module …`).
- Tool permission prompts, model switching, attachments and a session list are
  not implemented.
- Plain `http://` is fine on a LAN/tailnet. Use HTTPS (reverse proxy) anywhere else.
