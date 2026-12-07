# Plan — Mobile push notifications through ntfy

## Contracts

- `packages/shared-contracts/src/routes/push.routes.ts`: `pushSettingsSchema`, `pushSettingsViewSchema` (token replaced
  by `hasToken`), routes `push.getSettings`, `push.setSettings`, `push.sendTest`; registered in `routes.ts`.

## Daemon

- `apps/daemon/src/host/daemonPushNotifier.ts`: `DaemonPushNotifier({ settings, eventPublisher, sessions, fetch? })`.
  - `start()` subscribes to `chat.stream.updated`, `sessions.status.changed`, `scheduledTasks.notification`; `stop()`
    unsubscribes.
  - Settings through `configPresenter.getSetting/setSetting`; the generated topic is persisted on first read.
  - Prompt de-duplication by tool call / elicitation id (bounded set of 500).
  - Pure helpers exported for tests: `findNewPrompt`, `toNtfyBody`, `toSettingsView`, `defaultPushSettings`.
- `index.ts`: construct after the trigger runtime, `start()`, pass to `createDaemonDispatcher` (new last positional
  parameter), `stop()` in both shutdown paths.
- `daemonDispatcher.ts`: handlers for the three routes.

## Mobile

- Native module `Modules/Device` (Kotlin, Android only): `openUrl`, `copyText`, `pickImage`, `takeLaunchUrl`, `onLink`.
  `DeviceLinks` is a `NitroActivityInitializer` that captures `argos://` intents (launch and `onNewIntent`).
- `AndroidManifest.xml`: `VIEW`/`BROWSABLE` intent filter for the `argos` scheme.
- `src/lib/push.ts`: route calls, `ntfySubscribeUrl`, `topicUrl`, `chatFromLink`; `src/lib/device.ts`: native wrapper.
- `src/screens/Notifications.tsx`, linked from Connection; `Chats` routes `argos://chat/<id>` to the chat.
