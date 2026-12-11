# Plan

## Approach

All changes live in `packages/acp-runtime/src/protocol/acpMessageFormatter.ts`.

1. Move the existing `DATA_URL_PATTERN` parsing into a module-level `parseDataUrl` helper
   shared by the instance history path and the static prompt-input path.
2. In `mapInput`, parse each image/audio `file.content`; use the parsed payload and MIME
   type when it is a data URL, otherwise keep the raw string and the file MIME type.
3. Add a `mapInput` regression test with one data URL image and one raw base64 image.

## Affected interfaces

`AcpMessageFormatter.mapInput` output changes only when `file.content` is a data URL:
`image.data` / `audio.data` carry the payload without the prefix, and `mimeType` comes from
the URL. Callers and shared contracts are unchanged.

## Data flow / compatibility

- Clipboard image: the UI keeps `content` as a data URL, the daemon forwards `MessageFile`
  unchanged, and the ACP mapping normalizes it before `session/prompt`.
- Raw base64 input from other callers still passes through.
- The history path already parsed data URLs and is behaviorally untouched.

## Test strategy

- Extend `apps/desktop/test/main/presenter/llmProviderPresenter/acpMessageFormatter.test.ts`
  with a `mapInput` case covering a data URL and raw base64.
- Run the targeted vitest suite, `bun run format`, and `bun run check`.
